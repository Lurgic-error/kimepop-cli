package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

const MaxAttempts = 8

func migrateDelivery(ctx context.Context, tx ddlExecutor, postgres bool) error {
	seq := "INTEGER PRIMARY KEY"
	if postgres {
		seq = "BIGSERIAL PRIMARY KEY"
	}
	for _, q := range []string{
		"CREATE TABLE IF NOT EXISTS kp_outbox (seq " + seq + ", event_id TEXT NOT NULL UNIQUE, body TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, due BIGINT NOT NULL DEFAULT 0, lease TEXT NOT NULL DEFAULT '')",
		"CREATE INDEX IF NOT EXISTS kp_outbox_due ON kp_outbox (due,seq)",
		"CREATE TABLE IF NOT EXISTS kp_inbox (consumer TEXT NOT NULL, event_id TEXT NOT NULL, PRIMARY KEY(consumer,event_id))",
	} {
		if _, err := tx.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

type deliveryTx struct{ transaction }

func (t deliveryTx) Enqueue(m app.Message) error {
	if tenant := t.reads.tenant; tenant != "" {
		if m.TenantID != "" && m.TenantID != tenant {
			return errTenant
		}
		m.TenantID = tenant
	}
	body, err := json.Marshal(m)
	if err != nil {
		return err
	}
	_, err = t.ExecContext(t.ctx, "INSERT INTO kp_outbox(event_id,body) VALUES ($1,$2)", m.EventID, string(body))
	return err
}

// Deliver leases one due notification without holding a database connection
// during network I/O. Publication must be idempotent by event ID. An expired
// lease is recoverable even if the previous publisher never returned.
func (db *DB) Deliver(ctx context.Context, now time.Time, publish func(context.Context, app.Message) error) (bool, error) {
	if _, err := db.activeTenant(ctx, db); err != nil {
		return false, err
	}
	lock := ""
	if db.postgres {
		lock = " FOR UPDATE SKIP LOCKED"
	}
	claim := "UPDATE kp_outbox SET lease=$1, due=$2 WHERE seq=(SELECT seq FROM kp_outbox WHERE due<=$3 AND attempts<$4 ORDER BY due,seq LIMIT 1" + lock + ") RETURNING event_id,body,attempts"
	lease := rand.Text()
	var id, body string
	var attempts int
	err := db.QueryRowContext(ctx, claim, lease, now.Add(time.Minute).UnixMilli(), now.UnixMilli(), MaxAttempts).Scan(&id, &body, &attempts)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var msg app.Message
	if err = json.Unmarshal([]byte(body), &msg); err == nil {
		if db.scope != nil && msg.TenantID == "" {
			msg.TenantID = db.scope.tenant
		}
		if msg.SchemaVersion != 1 || msg.EventID != id || db.scope != nil && msg.TenantID != db.scope.tenant {
			err = errors.New("invalid outbox message")
		} else {
			timeout, cancel := context.WithTimeout(ctx, 30*time.Second)
			err = publish(timeout, msg)
			cancel()
		}
	}
	if err != nil {
		delay := time.Second << attempts
		release := changed(db.ExecContext(ctx, "UPDATE kp_outbox SET attempts=attempts+1,due=$1,lease='' WHERE event_id=$2 AND lease=$3", now.Add(delay).UnixMilli(), id, lease))
		return false, errors.Join(err, release)
	}
	err = changed(db.ExecContext(ctx, "DELETE FROM kp_outbox WHERE event_id=$1 AND lease=$2", id, lease))
	return err == nil, err
}

// Requeue only a quarantined message. Never steal a live worker's lease.
func (db *DB) Requeue(ctx context.Context, id string) error {
	return changed(db.ExecContext(ctx, "UPDATE kp_outbox SET due=0,attempts=0 WHERE event_id=$1 AND attempts>=$2", id, MaxAttempts))
}

// Consume records the deduplication marker and local effects atomically.
// The handler must use the supplied transaction for all durable side effects.
func (db *DB) Consume(ctx context.Context, consumer, eventID string, handle func(app.Tx) error) error {
	if consumer == "" || eventID == "" {
		return errors.New("consumer and event ID required")
	}
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, "INSERT INTO kp_inbox(consumer,event_id) VALUES($1,$2) ON CONFLICT DO NOTHING", consumer, eventID)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil || n == 0 {
		return err
	}
	unit, err := db.tenantUnit(ctx, tx)
	if err != nil {
		return err
	}
	if err = handle(unit); err != nil {
		return err
	}
	return tx.Commit()
}

// OutboxCounts aggregates a service's isolated queue without reading payloads.
func (db *DB) OutboxCounts(ctx context.Context) (pending, failed int64, err error) {
	if !db.outbox {
		return 0, 0, errors.New("outbox disabled")
	}
	err = db.QueryRowContext(ctx, "SELECT COUNT(*), COUNT(CASE WHEN attempts >= $1 THEN 1 END) FROM kp_outbox", MaxAttempts).Scan(&pending, &failed)
	return
}
