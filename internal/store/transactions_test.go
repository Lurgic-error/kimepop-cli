package store_test

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestNodeTransactionRetry(t *testing.T) {
	postgresContract(t, func(t *testing.T, driver, dsn string) {
		db, err := store.Open(t.Context(), driver, dsn, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		for _, tc := range []struct {
			code  string
			want  int
			retry bool
		}{{"40001", 2, true}, {"40P01", 2, true}, {"23505", 1, false}, {"08007", 1, false}, {"0A000", 1, false}} {
			t.Run(tc.code, func(t *testing.T) {
				calls := 0
				cause := &pgconn.PgError{Code: tc.code, Message: "not supported"}
				err := db.Transaction(t.Context(), func(tx app.Tx) error {
					calls++
					if err := tx.Save("sample", tc.code, 1, app.Record{"version": 1}); err != nil {
						return err
					}
					if calls == 1 {
						return fmt.Errorf("failure: %w", cause)
					}
					return nil
				})
				if calls != tc.want || tc.retry != (err == nil) {
					t.Errorf("calls %d err %v", calls, err)
				}
				if tc.code == "23505" && !errors.Is(err, app.ErrConflict) {
					t.Error("lost unique conflict")
				}
				if tc.code == "08007" && !errors.Is(err, cause) {
					t.Error("unknown commit result changed")
				}
			})
		}
		ctx, cancel := context.WithCancel(t.Context())
		err = db.Transaction(ctx, func(app.Tx) error { cancel(); return &pgconn.PgError{Code: "40001"} })
		if !errors.Is(err, context.Canceled) {
			t.Errorf("cancellation lost: %v", err)
		}
	})
}

// Force both transactions to read the same version. Only committed attempts
// may produce notifications and the retry must observe the newer version.
func TestConcurrentPostgresWrites(t *testing.T) {
	postgresContract(t, func(t *testing.T, driver, dsn string) {
		db, err := store.Open(t.Context(), driver, dsn, nil, store.WithOutbox)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		if err := db.Transaction(ctx, func(tx app.Tx) error { return tx.Save("counter", "c", 1, app.Record{"version": 1, "count": 0}) }); err != nil {
			t.Fatal(err)
		}
		var calls, published atomic.Int32
		barrier := make(chan struct{})
		m := app.Module{Authorize: func(app.Record, string, app.Record) bool { return true }, Validate: func(app.Record) error { return nil }, OnEvent: func(app.Event) { published.Add(1) }}
		m.Key = "counter"
		m.ID = "counterId"
		m.Fields = map[string]schema.Field{"count": {Type: "integer"}}
		m.CustomActions = map[string]schema.Action{"increment": {Target: "record"}}
		m.Apply = func(action string, r, input, actor app.Record) error {
			if calls.Add(1) == 2 {
				close(barrier)
			}
			select {
			case <-barrier:
			case <-ctx.Done():
				return ctx.Err()
			}
			r["count"] = r["count"].(float64) + 1
			return nil
		}
		service := app.New(db, []app.Module{m}, app.Auth{})
		var wg sync.WaitGroup
		for range 2 {
			wg.Go(func() {
				_, _, err := service.Execute(ctx, app.Request{Module: m, Actor: app.Record{"userId": "u"}, Route: schema.Route{Action: "increment", Event: "INCREMENTED"}, ID: "c", Items: []app.Record{{}}})
				if err != nil {
					t.Error(err)
				}
			})
		}
		wg.Wait()
		var version, count, audits, queued int
		err = db.QueryRow("SELECT version,data->>'count',(SELECT count(*) FROM kp_audit),(SELECT count(*) FROM kp_outbox) FROM kp_records WHERE id='c'").Scan(&version, &count, &audits, &queued)
		if err != nil || version != 3 || count != 2 || published.Load() != 2 || audits != 2 || queued != 2 {
			t.Errorf("version %d count %d published %d audit %d outbox %d error %v", version, count, published.Load(), audits, queued, err)
		}
	})
}

func TestLoginBudgetPostgres(t *testing.T) {
	postgresContract(t, func(t *testing.T, driver, dsn string) {
		db, err := store.Open(t.Context(), driver, dsn, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		now := time.Now()
		var granted atomic.Int32
		var wg sync.WaitGroup
		for range 25 {
			wg.Go(func() {
				refund, err := db.ReserveLogin(t.Context(), "network", "pair", now)
				if err != nil {
					t.Error(err)
				}
				if refund != nil {
					granted.Add(1)
				}
			})
		}
		wg.Wait()
		if granted.Load() != 10 {
			t.Error("budget", granted.Load())
		}
		refund, err := db.ReserveLogin(t.Context(), "network", "pair", now.Add(16*time.Minute))
		if err != nil || refund == nil {
			t.Fatal("window did not expire", err)
		}
		refund()
		refund()
	})
}

func TestSQLiteRelayContention(t *testing.T) {
	path := t.TempDir() + "/enterprise.db"
	open := func() *store.DB {
		db, err := store.Open(t.Context(), "sqlite", path, nil, store.WithScope("tenant", "service"), store.WithOutbox)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
		return db
	}
	worker, service := open(), open()
	conn, err := worker.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := conn.ExecContext(t.Context(), "BEGIN EXCLUSIVE"); err != nil {
		t.Fatal(err)
	}
	released := make(chan error, 1)
	go func() {
		time.Sleep(80 * time.Millisecond)
		_, err := conn.ExecContext(context.Background(), "COMMIT")
		released <- err
	}()
	revoked, err := service.Revoked(t.Context(), "signed")
	if err != nil || revoked {
		t.Errorf("short worker lock interrupted verification: %v", err)
	}
	if err := <-released; err != nil {
		t.Fatal(err)
	}
}
