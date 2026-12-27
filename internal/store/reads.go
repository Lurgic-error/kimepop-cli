package store

import (
	"context"
	"database/sql"
	"errors"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"os"
	"sync/atomic"
	"time"
)

type querySignals struct {
	reads, slow, repeated, replica, elapsed atomic.Uint64
	threshold                               time.Duration
}
type readTracker struct {
	limit       int64
	tenant      string
	signals     *querySignals
	occurrences map[[2]string]int
}

func (db *DB) configureReads() error {
	db.signals.threshold = 250 * time.Millisecond
	if raw := os.Getenv("KIMEPOP_DB_SLOW_THRESHOLD"); raw != "" {
		d, err := time.ParseDuration(raw)
		if err != nil || d < time.Millisecond {
			return errors.New("invalid KIMEPOP_DB_SLOW_THRESHOLD")
		}
		db.signals.threshold = d
	}
	return nil
}

func (db *DB) newTracker() *readTracker {
	return &readTracker{signals: &db.signals, occurrences: map[[2]string]int{}}
}

// Include cursor consumption in elapsed time. Repeated reads are a diagnostic
// signal, not proof of an N+1 problem. Do not retain IDs, queries or parameters.
func (t *readTracker) observe(module, operation string) func() {
	start := time.Now()
	key := [2]string{module, operation}
	t.occurrences[key]++
	if t.occurrences[key] == 5 {
		t.signals.repeated.Add(1)
	}
	return func() {
		elapsed := time.Since(start)
		t.signals.reads.Add(1)
		t.signals.elapsed.Add(uint64(elapsed))
		if elapsed >= t.signals.threshold {
			t.signals.slow.Add(1)
		}
	}
}
func (db *DB) QueryStats() app.QueryStats {
	s := &db.signals
	return app.QueryStats{Reads: s.reads.Load(), Repeated: s.repeated.Load(), Slow: s.slow.Load(), Elapsed: time.Duration(s.elapsed.Load()), Replica: s.replica.Load()}
}

type origin struct{ cluster, database, schema, tenant, service string }

func identify(ctx context.Context, tx *sql.Tx, standby bool) (origin, error) {
	var id origin
	var recovery bool
	err := tx.QueryRowContext(ctx, `SELECT system_identifier::text,current_database(),current_schema(),coalesce(tenant,''),coalesce(service,''),pg_is_in_recovery()
 FROM pg_control_system() LEFT JOIN kp_scope ON singleton=1`).Scan(&id.cluster, &id.database, &id.schema, &id.tenant, &id.service, &recovery)
	if err != nil || recovery != standby {
		return origin{}, errors.New("cannot verify database origin or recovery mode")
	}
	return id, nil
}
func (db *DB) connectReplica(ctx context.Context) error {
	dsn := os.Getenv("KIMEPOP_DB_READ_REPLICA")
	if dsn == "" {
		return nil
	}
	if !db.postgres {
		return errors.New("read replica requires PostgreSQL")
	}
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	db.origin, err = identify(ctx, tx, false)
	if err != nil {
		return err
	}
	db.replica, err = sql.Open("pgx", dsn)
	if err != nil {
		return errors.New("invalid read replica configuration")
	}
	db.pool.configure(db.replica)
	return db.replicaTransaction(ctx, func(app.Reader) error { return nil })
}
func (db *DB) Close() error {
	if db.replica != nil {
		return errors.Join(db.replica.Close(), db.DB.Close())
	}
	return db.DB.Close()
}
func (db *DB) ReplicaRead(ctx context.Context, read func(app.Reader) error) error {
	if db.replica == nil {
		return app.Problem{Code: "VALIDATION_ERROR", Message: "Read replica unavailable"}
	}
	if _, err := db.activeTenant(ctx, db); err != nil {
		return err
	}
	db.signals.replica.Add(1)
	return db.replicaTransaction(ctx, read)
}
func (db *DB) replicaTransaction(ctx context.Context, read func(app.Reader) error) error {
	tx, err := db.replica.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return errors.New("cannot open read replica")
	}
	defer tx.Rollback()
	if err = db.pool.localTimeouts(ctx, tx); err != nil {
		return err
	}
	id, err := identify(ctx, tx, true)
	if err != nil || id != db.origin {
		return errors.New("read replica identity mismatch")
	}
	unit := transaction{reads: db.newTracker(), projections: db.projections, protection: db.protection, Tx: tx, ctx: ctx, postgres: true}
	if err = read(struct{ app.Reader }{unit}); err != nil {
		return err
	}
	return tx.Commit()
}
