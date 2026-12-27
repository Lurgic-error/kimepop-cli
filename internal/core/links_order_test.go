package core

import (
	"errors"
	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"net/http/httptest"
	"testing"
)

func TestOrderedDelivery(t *testing.T) {
	db, _, journal := linkedOrder(t, "update")
	l := journal.sources[0]
	l.Ordered = true
	l.TargetModule = "invoice"
	l.Source = "orders"
	l.Target = "billing"
	journal.sources[0] = l
	emit := func(record, id string, rollback bool) error {
		return db.Transaction(t.Context(), func(tx Tx) error {
			if err := journal.Stage(tx, []Event{{ID: record, EventID: id, Module: "order", Operation: "update", Entity: Record{"code": id}}}); err != nil {
				return err
			}
			if rollback {
				return ErrConflict
			}
			return nil
		})
	}
	if !errors.Is(emit("a", "rollback", true), ErrConflict) {
		t.Fatal("rollback")
	}
	for i, k := range []string{"a", "a", "b"} {
		if err := emit(k, []string{"first", "second", "another"}[i], false); err != nil {
			t.Fatal(err)
		}
	}
	tasks := map[string]queuedLink{}
	if err := db.Transaction(t.Context(), func(tx Tx) error {
		return tx.Visit(linkOutbox, application.Query{}, func(row Record) bool {
			task, err := linkTask(row)
			if err != nil {
				t.Error(err)
				return false
			}
			tasks[task.Payload["reference"].(string)] = task
			return true
		})
	}); err != nil {
		t.Fatal(err)
	}
	first, second, other := tasks["FIRST"], tasks["SECOND"], tasks["ANOTHER"]
	if first.Sequence != 1 || second.Sequence != 2 || other.Sequence != 1 || first.Stream != second.Stream || first.Stream == other.Stream || !integration.ValidDeliveryID(first.Stream) {
		t.Fatal("stream order", len(tasks))
	}
	deliver := func(task queuedLink, rollback bool) error {
		return db.Transaction(t.Context(), func(tx Tx) error {
			j := &linkJournal{engine: journal.engine, receive: l, id: task.ID, receipt: task.ID, digest: task.ID, sequence: task.Sequence, stream: task.Stream, response: httptest.NewRecorder()}
			if err := j.Check(tx); err != nil {
				return err
			}
			if err := j.Stage(tx, []Event{{Module: "invoice", Operation: "create"}}); err != nil {
				return err
			}
			if rollback {
				return ErrConflict
			}
			return nil
		})
	}
	if deliver(second, false) == nil {
		t.Fatal("gap accepted")
	}
	if err := deliver(other, false); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(deliver(first, true), ErrConflict) || deliver(second, false) == nil {
		t.Fatal("failed transaction advanced sequence")
	}
	for _, task := range []queuedLink{first, second} {
		if err := deliver(task, false); err != nil {
			t.Fatal(err)
		}
	}
	if !errors.Is(deliver(first, false), errReceived) {
		t.Fatal("receipt lost")
	}
	first.ID = "different"
	if !errors.Is(deliver(first, false), ErrConflict) {
		t.Fatal("stale event applied")
	}
}

func TestOrderedWorkersReserveOnlyTheHeadOfEachStream(t *testing.T) {
	a, _ := breakerPair(t)
	link := a.link
	link.Ordered = true
	link.BreakerThreshold = 8
	a = a.worker(link)
	b := a.worker(link)
	stage := func(record, id string) string {
		a.transaction(func(tx Tx) error {
			j := linkJournal{engine: a.serviceLinks, sources: []integration.Link{link}, trace: integration.RandomHex(16)}
			return j.Stage(tx, []Event{{ID: record, Module: link.SourceModule, Operation: link.Trigger, EventID: id, Entity: Record{"code": id}}})
		})
		return linkDigest(link.ID, "1", id)
	}
	head := a.take(stage("one", "created"))
	later := stage("one", "changed")
	for _, id := range []string{later, ""} {
		if q, err := b.claim(t.Context(), id); err != nil || q.ID != "" {
			t.Fatal("a second worker sent a later update before the first receipt", err)
		}
	}
	independent := stage("two", "independent")
	next, err := b.claim(t.Context(), "")
	if err != nil || next.ID != independent {
		t.Fatal("an unrelated stream was blocked", err)
	}
	b.finish(next, true)
	a.finish(head, true)
	update := b.take(later)
	if update.Attempts != 1 || update.Sequence != 2 {
		t.Fatal("waiting spent the retry budget")
	}
	b.finish(update, true)
	if stats := a.stats(); stats.Succeeded != 3 || stats.Pending != 0 || stats.Retried != 0 {
		t.Fatal("unexpected queue totals")
	}
	failed := a.take(stage("three", "failed"))
	a.finish(failed, false)
	stage("three", "follows-failed")
	if q, err := b.claim(t.Context(), ""); err != nil || q.ID != "" {
		t.Fatal("a later update bypassed a dead letter", err)
	}
}
