package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

type scope struct{ tenant, service string }

func WithScope(tenant, service string) Option {
	return func(db *DB) { db.scope = &scope{tenant, service} }
}

// Never silently adopt populated legacy tables into a new security boundary.
func (db *DB) bind(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, "CREATE TABLE IF NOT EXISTS kp_scope (singleton INTEGER PRIMARY KEY CHECK(singleton=1), tenant TEXT NOT NULL, service TEXT NOT NULL)"); err != nil {
		return err
	}
	var stored scope
	err := tx.QueryRowContext(ctx, "SELECT tenant,service FROM kp_scope WHERE singleton=1").Scan(&stored.tenant, &stored.service)
	if errors.Is(err, sql.ErrNoRows) {
		if db.scope == nil {
			return nil
		}
		if strings.TrimSpace(db.scope.tenant) == "" || strings.TrimSpace(db.scope.service) == "" {
			return errors.New("empty database scope")
		}
		var populated bool
		if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM kp_records) OR EXISTS(SELECT 1 FROM kp_audit)").Scan(&populated); err != nil {
			return err
		}
		if populated {
			return errors.New("populated database needs an explicit tenant migration")
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO kp_scope VALUES(1,$1,$2)", db.scope.tenant, db.scope.service)
	} else if err == nil && (db.scope == nil || stored != *db.scope) {
		return errors.New("database scope mismatch")
	}
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "CREATE TABLE IF NOT EXISTS kp_revocations (token_id TEXT PRIMARY KEY, expires BIGINT NOT NULL)")
	return err
}

func (db *DB) Revoke(ctx context.Context, id string, until time.Time) error {
	if id == "" || !until.After(time.Now()) {
		return errors.New("invalid revocation")
	}
	_, err := db.ExecContext(ctx, "INSERT INTO kp_revocations(token_id,expires) VALUES($1,$2) ON CONFLICT(token_id) DO UPDATE SET expires=excluded.expires WHERE kp_revocations.expires<excluded.expires", id, until.Unix())
	return err
}

func (db *DB) Revoked(ctx context.Context, id string) (bool, error) {
	var revoked bool
	err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM kp_revocations WHERE token_id=$1 AND expires>$2)", id, time.Now().Unix()).Scan(&revoked)
	return revoked, err
}

func (db *DB) EnterpriseScope(tenant, service string) bool {
	return db.outbox && db.scope != nil && db.scope.tenant == tenant && db.scope.service == service
}
