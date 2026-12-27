package jobs

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

type memoryQueue struct{ data []byte }

func (r *memoryQueue) Load(context.Context, string) (Snapshot, int64, error) {
	s := Snapshot{}
	if len(r.data) > 0 {
		return s, 0, json.Unmarshal(r.data, &s)
	}
	return s, 0, nil
}
func (r *memoryQueue) Commit(_ context.Context, _ string, _ int64, s Snapshot) (bool, error) {
	b, err := json.Marshal(s)
	r.data = b
	return true, err
}
func TestLocalDeadlineChecks(t *testing.T) {
	ctx := t.Context()
	at := func(s string) time.Time {
		v, err := time.Parse(time.RFC3339, s)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	now := at("2026-03-07T07:30:00Z")
	q := Service{Repo: &memoryQueue{}, Tenant: "fixture", Clock: func() time.Time { return now }, Limit: 1}
	s := Spec{ID: "local", Kind: "deadlines", Tries: 2, At: now, Timeout: time.Minute, Zone: "America/New_York", SkipAfter: 15, Backoff: 30, Holidays: []string{"2026-03-09"}}
	if err := q.Schedule(ctx, s); err != nil {
		t.Fatal(err)
	}
	run := func() {
		t.Helper()
		if err := q.Run(ctx, func(context.Context, Lease) error { return nil }); err != nil {
			t.Fatal(err)
		}
	}
	check := func(status, expected string) {
		t.Helper()
		state, err := q.Get(ctx, s.ID)
		if err != nil || state.Status != status || !state.Next.Equal(at(expected)) {
			t.Fatalf("got %s %v %v", state.Status, state.Next, err)
		}
	}
	run()
	// The 02:30 spring gap and the following holiday are both skipped.
	check("waiting", "2026-03-10T06:30:00Z")
	now = at("2026-03-10T06:46:00Z")
	if _, ok, err := q.Claim(ctx); err != nil || ok {
		t.Fatal("late run leased")
	}
	check("waiting", "2026-03-11T06:30:00Z")
	now = at("2026-03-11T06:30:00Z")
	lease, ok, err := q.Claim(ctx)
	if err != nil || !ok {
		t.Fatal(err)
	}
	now = lease.Until
	if _, ok, err := q.Claim(ctx); err != nil || ok {
		t.Fatal("backoff bypassed")
	}
	check("waiting", "2026-03-11T06:31:30Z")
	now = now.Add(time.Second * 30)
	l, ok, err := q.Claim(ctx)
	if err != nil || !ok {
		t.Fatal(err)
	}
	if q.Complete(ctx, lease.ID, lease.Token, true) == nil {
		t.Fatal("retired lease accepted")
	}
	if err := q.Complete(ctx, l.ID, l.Token, false); err != nil {
		t.Fatal(err)
	}
	if err := q.Retry(ctx, s.ID); err != nil {
		t.Fatal(err)
	}
	run()
	if err := q.Cancel(ctx, s.ID); err != nil {
		t.Fatal(err)
	}
	if err := q.Schedule(ctx, s); err != nil {
		t.Fatal(err)
	}
	state, _ := q.Get(ctx, s.ID)
	if state.Status != "cancelled" {
		t.Fatal("reactivated by accident")
	}
	now = at("2026-10-31T05:30:00Z")
	s.ID = "fold"
	s.At = now
	s.Holidays = nil
	if err := q.Schedule(ctx, s); err != nil {
		t.Fatal(err)
	}
	run()
	check("waiting", "2026-11-01T05:30:00Z")
	now = at("2026-11-01T05:30:00Z")
	run()
	check("waiting", "2026-11-02T06:30:00Z")
	s.Zone = "Local"
	s.ID = "bad"
	if q.Schedule(ctx, s) == nil {
		t.Fatal("machine-dependent time zone")
	}
}
