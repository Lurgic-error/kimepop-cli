package core

import (
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Independent workers share the real serialized SQLite transaction boundary.
// Test-controlled claim/settle ordering replaces an external HTTP dependency.
type breakerWorker struct {
	*serviceLinks
	t    *testing.T
	link integration.Link
	db   *store.DB
}

func openBreakerWorker(t *testing.T, path string) breakerWorker {
	t.Helper()
	db, err := store.Open(t.Context(), "sqlite", path, nil, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	l := integration.Link{ID: "invoice", Enabled: true, Version: 1, Protocol: "event", Source: "orders", SourceModule: "order", TargetModule: "invoice",
		Trigger: "create", TimeoutMS: 3000, BreakerThreshold: 1, CooldownMS: 60000,
		Mappings: []integration.Mapping{{From: "code", To: "reference", Type: "string", Transform: "uppercase", Required: true}}}
	return breakerWorker{t: t, db: db}.worker(l)
}

func breakerPair(t *testing.T) (breakerWorker, breakerWorker) {
	t.Helper()
	first := openBreakerWorker(t, ":memory:")
	return first, first.worker(first.link)
}

func (w breakerWorker) worker(l integration.Link) breakerWorker {
	w.link = l
	w.serviceLinks = &serviceLinks{repo: w.db, active: map[string]integration.Link{l.ID: l}}
	return w
}

func (w breakerWorker) transaction(work func(Tx) error) {
	w.t.Helper()
	if err := w.db.Transaction(w.t.Context(), work); err != nil {
		w.t.Fatal(err)
	}
}

func (w breakerWorker) stage(event string) string {
	w.t.Helper()
	w.transaction(func(tx Tx) error {
		j := linkJournal{engine: w.serviceLinks, sources: []integration.Link{w.link}, trace: integration.RandomHex(16)}
		return j.Stage(tx, []Event{{Module: w.link.SourceModule, Operation: w.link.Trigger, EventID: event, Entity: Record{"code": "test"}}})
	})
	return linkDigest(w.link.ID, strconv.Itoa(w.link.Version), event)
}

func (w breakerWorker) take(id string) queuedLink {
	w.t.Helper()
	task, err := w.claim(w.t.Context(), id)
	if err != nil || task.ID != id {
		w.t.Fatalf("Expected one available delivery, error %v", err)
	}
	return task
}

func (w breakerWorker) finish(task queuedLink, ok bool) {
	w.t.Helper()
	status := 503
	if ok {
		status = 201
	}
	if err := w.settle(w.t.Context(), task, integration.DeliveryResult{Status: status}, ok, time.Millisecond); err != nil {
		w.t.Fatal(err)
	}
}

func (w breakerWorker) stats() linkStats {
	w.t.Helper()
	var m linkStats
	w.transaction(func(tx Tx) error {
		var err error
		m, err = readLinkStats(tx, w.link)
		return err
	})
	return m
}

func (w breakerWorker) expire() {
	w.transaction(func(tx Tx) error {
		return w.metrics(tx, w.link, func(s *linkStats) { s.OpenUntil = 1 })
	})
}

func TestLinkWorkflowGroupBelongsToOneEvent(t *testing.T) {
	db := filepath.Join(t.TempDir(), "orders.db")
	w := openBreakerWorker(t, db)
	second := w.link
	second.ID = "dispatch"
	links := []integration.Link{w.link, second}
	trace := integration.RandomHex(16)
	w.transaction(func(tx Tx) error {
		j := linkJournal{engine: w.serviceLinks, sources: links, trace: trace}
		return j.Stage(tx, []Event{
			{Module: "order", Operation: "create", EventID: "change-one", Entity: Record{"code": "one"}},
			{Module: "order", Operation: "create", EventID: "change-two", Entity: Record{"code": "two"}},
		})
	})
	w.db.Close()
	restarted := openBreakerWorker(t, db)
	var last string
	for _, change := range []string{"change-one", "change-two"} {
		var group string
		for _, link := range links {
			worker := restarted.worker(link)
			task := worker.take(linkDigest(link.ID, "1", change))
			row, err := linkRecord(task)
			id, _ := row["eventGroup"].(string)
			if err != nil || len(id) != 32 || id == trace || id == last || group != "" && group != id {
				t.Fatalf("Expected independent opaque change IDs shared only across one change, got %q", id)
			}
			group = id
			worker.finish(task, true)
			result, err := linkRecord(worker.stats().Trace)
			if err != nil || result["eventGroup"] != group {
				t.Fatal("monitor lost the group of the committed delivery")
			}
		}
		last = group
	}
}

func TestLinksBreakerSingleTrialAcrossWorkers(t *testing.T) {
	a, b := breakerPair(t)
	slow := a.take(a.stage("slow"))
	lateFailure := a.take(a.stage("late-failure"))
	b.finish(b.take(b.stage("failure")), false)
	first, second := a.stage("first"), b.stage("second")
	if q, err := a.claim(t.Context(), first); err != nil || q.ID != "" {
		t.Fatal("open circuit admitted a delivery")
	}
	a.expire()
	type response struct {
		task queuedLink
		err  error
	}
	out := make(chan response, 2)
	for i, worker := range []breakerWorker{a, b} {
		id := []string{first, second}[i]
		go func() { task, err := worker.claim(t.Context(), id); out <- response{task, err} }()
	}
	var trial queuedLink
	for range 2 {
		r := <-out
		if r.err != nil {
			t.Fatal(r.err)
		}
		if r.task.ID != "" {
			if trial.ID != "" {
				t.Fatal("concurrent workers admitted two trials")
			}
			trial = r.task
		}
	}
	if trial.ID == "" {
		t.Fatal("no half-open trial")
	}
	waiting := first
	if trial.ID == first {
		waiting = second
	}
	a.finish(slow, true)
	if other, err := b.claim(t.Context(), waiting); err != nil || other.ID != "" {
		t.Fatal("late success released a different worker's half-open trial")
	}
	if got := b.stats().summary(b.link, time.Now().UnixMilli())["breaker"]; got != "half-open" {
		t.Fatalf("active trial reported as %v", got)
	}
	b.finish(trial, true)
	a.finish(lateFailure, false)
	if got := a.stats().summary(a.link, time.Now().UnixMilli())["breaker"]; got != "closed" {
		t.Fatalf("old failure changed a recovered breaker to %v", got)
	}
	b.finish(b.take(waiting), true)
	m := a.stats()
	if m.Sent != 5 || m.Succeeded != 3 || m.Failed != 2 || m.Dead != 2 || m.Pending != 0 {
		t.Fatal("lost delivery outcomes")
	}
}

func TestLinksBreakerExpiredTrialIsFenced(t *testing.T) {
	a, b := breakerPair(t)
	a.finish(a.take(a.stage("failure")), false)
	a.expire()
	lost := a.take(a.stage("lost"))
	a.expire()
	recovered := b.take(b.stage("recovered"))
	a.finish(lost, true)
	if other, err := b.claim(t.Context(), a.stage("waiting")); err != nil || other.ID != "" {
		t.Fatal("expired trial unlocked its replacement")
	}
	b.finish(recovered, false)
	if b.stats().OpenUntil <= time.Now().UnixMilli() {
		t.Fatal("failed probe did not start a new cooldown")
	}
}

func TestLinksBreakerReclaimsSameDeliveryAfterReopen(t *testing.T) {
	file := filepath.Join(t.TempDir(), "worker.db")
	a := openBreakerWorker(t, file)
	a.finish(a.take(a.stage("failure")), false)
	a.expire()
	trial := a.take(a.stage("trial"))
	if err := a.db.Close(); err != nil {
		t.Fatal(err)
	}
	b := openBreakerWorker(t, file)
	if got := b.stats().summary(b.link, time.Now().UnixMilli())["breaker"]; got != "half-open" {
		t.Fatalf("reopened worker lost active trial, got %v", got)
	}
	if q, err := b.claim(t.Context(), ""); err != nil || q.ID != "" {
		t.Fatal("reopened worker took an unexpired lease")
	}
	// Advance both persisted lease clocks without waiting for a network timeout.
	b.transaction(func(tx Tx) error {
		row, err := tx.Get(linkOutbox, trial.ID)
		if err != nil {
			return err
		}
		row["next"], row["version"] = 1, trial.Version+1
		return tx.Save(linkOutbox, trial.ID, trial.Version+1, row)
	})
	b.expire()
	retry, err := b.claim(t.Context(), "")
	if err != nil || retry.ID != trial.ID || retry.Attempts != 2 || retry.Lease == trial.Lease {
		t.Fatal("expired lease did not recover its original delivery with a new lease")
	}
	if err := b.settle(t.Context(), trial, integration.DeliveryResult{Status: 201}, true, 0); err != ErrConflict {
		t.Fatal("older lease settled a reclaimed delivery")
	}
	b.finish(retry, true)
	m := b.stats()
	if m.Sent != 3 || m.Retried != 1 || m.Succeeded != 1 || m.Dead != 1 || m.Pending != 0 || m.OpenUntil != 0 {
		t.Fatal("recovered delivery did not reconcile")
	}
}

func TestLinksMetricsIsolateReceiverVersions(t *testing.T) {
	a, _ := breakerPair(t)
	updated := a.link
	updated.Version++
	b := a.worker(updated)
	receive := func(w breakerWorker, id string, duplicate bool) {
		t.Helper()
		w.transaction(func(tx Tx) error {
			j := linkJournal{engine: w.serviceLinks, receive: w.link, id: id, trace: integration.RandomHex(16),
				receipt:  linkDigest(w.link.ID, strconv.Itoa(w.link.Version), w.link.Source, id),
				response: httptest.NewRecorder(), digest: linkDigest("fixture")}
			err := j.Check(tx)
			if duplicate {
				if err != errReceived {
					t.Fatal("lost receipt for replayed delivery")
				}
				return nil
			}
			if err != nil {
				return err
			}
			return j.Stage(tx, []Event{{Module: w.link.TargetModule, Operation: "create"}})
		})
	}
	id := linkDigest("same-key")
	receive(a, id, false)
	receive(b, id, false)
	receive(a, id, true)
	receive(b, id, true)
	receive(a, linkDigest("later"), false)
	if m := b.stats(); m.Received != 1 || len(m.History) != 1 || m.Trace.Operation != "receive" || a.stats().Received != 2 {
		t.Fatal("receiver metrics combined versions or duplicated an acknowledged command")
	}
}

func TestLinksMetricsFollowExactBinding(t *testing.T) {
	a, _ := breakerPair(t)
	old := a.take(a.stage("old"))
	a.finish(a.take(a.stage("failure")), false)
	for _, version := range []int{1, 2} {
		link := a.link
		if version == 1 {
			link.TimeoutMS++
		} else {
			link.Version = version
		}
		b := a.worker(link)
		m := b.stats()
		if m.Pending != 0 || m.Sent != 0 || m.Dead != 0 || m.OpenUntil != 0 || len(m.History) != 0 {
			t.Fatal("different binding inherited deliveries, traces or breaker")
		}
		if version == 2 {
			b.finish(b.take(b.stage("new")), true)
			a.finish(old, false)
			m = b.stats()
			if m.Sent != 1 || m.Succeeded != 1 || m.Dead != 0 || m.Pending != 0 || len(m.History) != 1 {
				t.Fatal("older worker changed new binding counts")
			}
		}
	}
}

func TestLinksLegacyRecountsOnlyBoundQueue(t *testing.T) {
	a, _ := breakerPair(t)
	stale := a.take(a.stage("legacy-lease"))
	a.finish(a.take(a.stage("failure")), false)
	a.stage("pending")
	// The legacy row had only the stable ID. Its history cannot prove a version.
	if _, err := a.db.Exec("DELETE FROM kp_records WHERE module=?", linkMetrics); err != nil {
		t.Fatal(err)
	}
	a.transaction(func(tx Tx) error {
		old, err := linkRecord(linkStats{Version: 1, Sent: 99, Pending: 87, Dead: 12, History: []linkTrace{{Status: 404}}})
		if err != nil {
			return err
		}
		return tx.Save(linkMetrics, linkDigest(a.link.ID), 1, old)
	})
	m := a.stats()
	if m.Pending != 2 || m.Dead != 1 || m.Sent != 0 || len(m.History) != 0 {
		t.Fatal("unattributed legacy metrics exposed or active backlog lost")
	}
	link := a.link
	link.Version++
	if other := a.worker(link).stats(); other.Pending != 0 || other.Dead != 0 {
		t.Fatal("retired tasks carried into another contract")
	}
	a.finish(stale, true)
	m = a.stats()
	if m.Pending != 1 || m.Dead != 1 || m.Succeeded != 1 {
		t.Fatal("first upgraded settlement double-counted the legacy backlog")
	}
	a.transaction(func(tx Tx) error { _, err := tx.Get(linkMetrics, linkDigest(a.link.ID)); return err })
}
