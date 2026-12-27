package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Mirror tests/fixtures/workflow-network.cjs without requiring a JS runtime
// to test the Go outbox. Each owner stages four completed changes with the
// same request trace. A pending vote is an explicit negative control.
func TestWorkflowNetworkDeliveryReplay(t *testing.T) {
	steps := [][]string{{"draft", "submitted"}, {"submitted", "approved"}, {"submitted", "returned"}, {"returned", "draft"}}
	trace := integration.RandomHex(16)
	groups := map[string]bool{}
	var staged int
	for owner := range 100 {
		staged += replayWorkflowOwner(t, owner, steps, trace, groups, false)
	}
	if staged != 5003 || len(groups) != 400 {
		t.Fatalf("staged %d deliveries from %d changes, want 5003 from 400", staged, len(groups))
	}
	paused := replayWorkflowOwner(t, 99, steps, trace, map[string]bool{}, true)
	if paused != 52 {
		t.Fatalf("pausing just one approval effect left %d deliveries, want 52", paused)
	}
	t.Logf("100 owners, 5000 enabled links, %d changes, %d deliveries, %d at owner 99 after pausing one effect", len(groups), staged, paused)
}

func replayWorkflowOwner(t *testing.T, owner int, steps [][]string, trace string, groups map[string]bool, paused bool) int {
	t.Helper()
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	profile := integration.Contracts{Version: 1, Service: fmt.Sprintf("owner%03d", owner)}
	want := map[string]int{}
	for i := range 50 {
		receiver, step := (owner+i+1)%100, i%len(steps)
		if owner == 99 && i >= 46 {
			receiver, step = 98, []int{1, 1, 2, -1}[i-46]
		}
		link := integration.Link{
			ID: fmt.Sprintf("delivery-%d-%d", owner, i), Version: 1, Enabled: !(paused && i == 47),
			Source: profile.Service, SourceModule: "claim", Trigger: "changeStatus",
			Target: fmt.Sprintf("owner%03d", receiver), TargetModule: "claim", Tenant: "default",
			Protocol: "event", Topic: fmt.Sprintf("claim.v1.owner%d.event%d", owner, i),
			Method: "POST", Path: "/api/v1/claims", Permission: "claim:create",
			TimeoutMS: 3000, Retries: 2, BackoffMS: 100, BreakerThreshold: 5, CooldownMS: 30000,
			Mappings: []integration.Mapping{
				{From: "reference", To: "reference", Type: "string", Transform: "uppercase", Required: true},
				{From: "quantity", To: "quantity", Type: "integer", Transform: "copy", Required: true},
			},
		}
		if step >= 0 {
			link.Transition = steps[step]
		}
		if link.Enabled {
			want[link.ID] = step
		}
		profile.Integrations = append(profile.Integrations, link)
	}
	raw, err := json.Marshal(profile)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := integration.ParseContracts(raw)
	if err != nil {
		t.Fatal(err)
	}
	journal := &linkJournal{engine: &serviceLinks{repo: db}, trace: trace}
	for _, link := range cfg.Integrations {
		if link.Enabled && link.Source == cfg.Service && link.Allows("default", "") {
			journal.sources = append(journal.sources, link)
		}
	}
	events := []Event{{Module: "claim", Operation: "changeStatus", EventID: "pending-vote",
		Previous: Record{"status": "submitted"}, Entity: Record{"status": "submitted", "reference": "vote", "quantity": 3}}}
	for i, step := range steps {
		events = append(events, Event{Module: "claim", Operation: "changeStatus", EventID: fmt.Sprintf("%s-event-%d", cfg.Service, i),
			Previous: Record{"status": step[0]}, Entity: Record{"status": step[1], "reference": fmt.Sprintf("case-%d", i), "quantity": 3, "reviewNote": "unmapped"}})
	}
	if owner == 0 {
		rollback := errors.New("rollback trial")
		trial := *journal
		err = db.Transaction(t.Context(), func(tx Tx) error {
			if err := trial.Stage(tx, events); err != nil {
				return err
			}
			return rollback
		})
		if !errors.Is(err, rollback) || trial.queued != 50 {
			t.Fatalf("rollback trial staged %d deliveries, error %v", trial.queued, err)
		}
	}
	if err := db.Transaction(t.Context(), func(tx Tx) error { return journal.Stage(tx, events) }); err != nil {
		t.Fatal(err)
	}
	expected := map[string]int{}
	for id, step := range want {
		for i, e := range events[1:] {
			if step < 0 || step == i {
				expected[linkDigest(id, "1", e.EventID)] = i
			}
		}
	}
	perEvent := map[int]string{}
	err = db.Transaction(t.Context(), func(tx Tx) error {
		for _, link := range journal.sources {
			stats, err := readLinkStats(tx, link)
			if err != nil {
				return err
			}
			count := 1
			if want[link.ID] < 0 {
				count = len(steps)
			}
			if stats.Pending != count {
				return fmt.Errorf("%s has %d pending deliveries, want %d", link.ID, stats.Pending, count)
			}
		}
		return tx.Visit(linkOutbox, application.Query{}, func(row Record) bool {
			task, err := linkTask(row)
			i, ok := expected[task.ID]
			if err != nil || !ok || task.ID != linkDigest(task.Link, "1", events[i+1].EventID) ||
				task.TraceID != trace || len(task.EventGroup) != 32 || task.Attempts != 0 ||
				len(task.Payload) != 2 || task.Payload["reference"] != fmt.Sprintf("CASE-%d", i) || task.Payload["quantity"] != float64(3) {
				t.Errorf("unexpected delivery, mapping or event identity for %s", cfg.Service)
				return false
			}
			delete(expected, task.ID)
			if group, seen := perEvent[i]; !seen {
				if groups[task.EventGroup] {
					t.Error("unrelated committed changes share a delivery group")
					return false
				}
				perEvent[i], groups[task.EventGroup] = task.EventGroup, true
			} else if task.EventGroup != group {
				t.Error("fan-out deliveries for one committed change were separated")
				return false
			}
			return true
		})
	})
	if err != nil || len(expected) != 0 || len(perEvent) != len(steps) {
		t.Fatalf("%s missing %d deliveries, persisted groups %d, error %v", cfg.Service, len(expected), len(perEvent), err)
	}
	return journal.queued
}
