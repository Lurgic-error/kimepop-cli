package store_test

import (
	"context"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestPersistentQueue(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { jobContract(t, "sqlite", filepath.Join(t.TempDir(), "jobs.db")) })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, jobContract) })
}
func jobContract(t *testing.T, driver, dsn string) {
	ctx := t.Context()
	db, err := store.Open(ctx, driver, dsn, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Date(2026, 1, 5, 12, 0, 0, 0, time.UTC)
	queue := func(db *store.DB, tenant string) jobs.Service {
		return jobs.Service{Repo: store.JobRepository{DB: db}, Tenant: tenant, Limit: 1, Clock: func() time.Time { return now }}
	}
	q := queue(db, "east")
	if err := store.InstallJobs(ctx, db.DB); err != nil {
		t.Fatal(err)
	}
	job := func(id string, priority int, due time.Time, needs ...string) jobs.Spec {
		return jobs.Spec{ID: id, Kind: "render", At: due, Priority: priority, Depends: needs, Timeout: time.Minute, Tries: 3}
	}
	add := func(spec jobs.Spec) {
		t.Helper()
		if err := q.Schedule(ctx, spec); err != nil {
			t.Fatal(spec.ID, err)
		}
	}
	add(job("base", 2, now))
	add(job("base", 2, now))
	if q.Schedule(ctx, job("base", 9, now)) == nil {
		t.Fatal("dedup conflict")
	}
	if q.Schedule(ctx, job("bad", 9, now, "missing")) == nil {
		t.Fatal("missing dependency")
	}
	add(job("child", 8, now, "base"))
	add(job("later", 5, now.Add(time.Hour)))
	add(job("small", 1, now))
	if _, ok, err := queue(db, "west").Claim(ctx); err != nil || ok {
		t.Fatal("wrong tenant")
	}
	second, err := store.Open(ctx, driver, dsn, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	other := queue(second, "east")
	var count atomic.Int32
	var wg sync.WaitGroup
	for i := range 6 {
		wg.Go(func() {
			worker := q
			if i%2 == 1 {
				worker = other
			}
			lease, ok, err := worker.Claim(ctx)
			if err != nil {
				t.Error(err)
			}
			if ok {
				count.Add(1)
				if lease.ID != "base" {
					t.Error("priority or concurrency")
				}
			}
		})
	}
	wg.Wait()
	if count.Load() != 1 {
		t.Fatal("lease count", count.Load())
	}
	state, err := other.Get(ctx, "base")
	if err != nil || state.Status != "running" {
		t.Fatal("not persistent", err)
	}
	now = now.Add(2 * time.Minute)
	if err := other.Complete(ctx, state.ID, state.Token, true); err == nil {
		t.Fatal("expired lease")
	}
	if err = q.Cancel(ctx, "small"); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := q.Claim(ctx); err != nil || ok {
		t.Fatal("backoff or dependency", err)
	}
	state, _ = q.Get(ctx, "base")
	if state.Status != "waiting" || !state.Next.Equal(now.Add(time.Second)) {
		t.Fatal(state)
	}
	now = state.Next
	lease, ok, err := q.Claim(ctx)
	if err != nil || !ok || lease.Attempt != 2 {
		t.Fatal(lease, err)
	}
	if q.Progress(ctx, lease.ID, lease.Token, 55) != nil || q.Progress(ctx, lease.ID, lease.Token, 50) == nil {
		t.Fatal("progress")
	}
	if q.Complete(ctx, lease.ID, lease.Token, false) != nil {
		t.Fatal("failed attempt")
	}
	state, _ = q.Get(ctx, "base")
	if !state.Next.Equal(now.Add(2 * time.Second)) {
		t.Fatal("backoff")
	}
	now = state.Next
	lease, _, _ = q.Claim(ctx)
	if q.Complete(ctx, lease.ID, lease.Token, false) != nil {
		t.Fatal("quarantine")
	}
	state, _ = q.Get(ctx, "base")
	if state.Status != "failed" || len(state.History) < 6 {
		t.Fatal(state)
	}
	if err = q.Retry(ctx, "base"); err != nil {
		t.Fatal(err)
	}
	if err = q.Run(ctx, func(ctx context.Context, l jobs.Lease) error {
		if l.ID != "base" {
			t.Fatal(l)
		}
		if _, ok := ctx.Deadline(); !ok {
			t.Fatal("no timeout")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	lease, ok, err = q.Claim(ctx)
	if err != nil || !ok || lease.ID != "child" {
		t.Fatal(lease, err)
	}
	if err = q.Complete(ctx, lease.ID, lease.Token, true); err != nil {
		t.Fatal(err)
	}
	recurring := job("weekly", 3, now)
	recurring.Cron = "0 9 * * MON"
	add(recurring)
	now = now.Add(31 * 24 * time.Hour)
	if err = q.Cancel(ctx, "later"); err != nil {
		t.Fatal(err)
	}
	lease, ok, err = q.Claim(ctx)
	if err != nil || !ok || lease.ID != "weekly" {
		t.Fatal(err)
	}
	if err = q.Complete(ctx, lease.ID, lease.Token, true); err != nil {
		t.Fatal(err)
	}
	state, _ = q.Get(ctx, "weekly")
	if !state.Next.After(now) || state.Next.Weekday() != time.Monday || state.Next.Hour() != 9 {
		t.Fatal("missed schedule recovery", state)
	}
}

func TestJobIsolation(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, "sqlite", ":memory:", nil, store.WithScope("east", "reports"), store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = store.InstallJobs(ctx, db.DB); err != nil {
		t.Fatal(err)
	}
	q := jobs.Service{Repo: store.JobRepository{DB: db}, Tenant: "west", Limit: 1}
	spec := jobs.Spec{ID: "j", Kind: "spool", Timeout: time.Second, Tries: 1, At: time.Now()}
	if err = q.Schedule(ctx, spec); err == nil {
		t.Fatal("wrong tenant")
	}
	q.Tenant = "east"
	if err = q.Schedule(ctx, spec); err != nil {
		t.Fatal(err)
	}
	if err = q.Run(ctx, func(context.Context, jobs.Lease) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if n, err := q.Compact(ctx, time.Now()); err != nil || n != 1 {
		t.Fatal(n, err)
	}
}
