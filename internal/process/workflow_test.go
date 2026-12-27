package process

import (
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func matrix() Workflow {
	return Workflow{Name: "order", Version: 1, Stages: []Stage{
		{ID: "inspect", Groups: []ReviewGroup{{ID: "quality", Role: "reviewer", Department: "desk", Permission: "review", Quorum: 2}, {ID: "legal", Role: "lawyer", Permission: "review", Quorum: 1}}},
		{ID: "decision", Exclusive: true, Groups: []ReviewGroup{{ID: "high", Permission: "review", Role: "director", Quorum: 1, When: []Condition{{"amount", "gte", "500.01"}}}, {ID: "low", Permission: "review", Role: "lead", Quorum: 1}}},
	}}
}
func reviewers() Directory {
	d := people()
	for _, id := range []string{"lawyer", "director", "lead"} {
		d[id] = Worker{Principal: Principal{ID: id, Tenant: "east", Roles: []string{id}, Permissions: []string{"review"}}}
	}
	return d
}
func TestWorkflowMatrix(t *testing.T) {
	w := matrix()
	now := instant("2026-01-01T00:00:00Z")
	dir := reviewers()
	facts := Facts{"amount": "500.01"}
	plan, err := w.Simulate(facts)
	if err != nil || len(plan) != 2 || len(plan[0].Groups) != 2 || plan[1].Groups[0].ID != "high" {
		t.Fatal(plan, err)
	}
	flow, err := w.Start("order-1", dir["owner"].Principal, now, facts)
	if err != nil {
		t.Fatal(err)
	}
	facts["amount"] = "1"
	w.Stages[0].Groups[0].Quorum = 1
	action := func(id, op, group, to string, success bool) {
		t.Helper()
		revision := flow.Revision
		c := FlowCommand{Kind: op, Group: group, Target: to, Reason: "decision", Until: now.Add(time.Hour)}
		if op == "attach" {
			c.File = to
		}
		err := flow.Apply(dir[id].Principal, dir, revision, now, c, func(_ Principal, record, file string) bool { return file == "proof" && record == "order-1" })
		if (err == nil) != success || !success && flow.Revision != revision {
			t.Fatal(id, op, err)
		}
	}
	action("owner", "approve", "quality", "", false)
	action("director", "approve", "high", "", false)
	action("a", "claim", "quality", "", true)
	action("a", "comment", "quality", "", true)
	action("a", "attach", "quality", "no", false)
	action("a", "attach", "quality", "proof", true)
	action("a", "delegate", "quality", "b", true)
	action("a", "approve", "quality", "", false)
	now = now.Add(2 * time.Hour)
	action("a", "approve", "quality", "", true)
	action("a", "approve", "quality", "", false)
	action("lawyer", "approve", "legal", "", true)
	if flow.Stage != 0 {
		t.Fatal("quorum skipped")
	}
	action("manager", "suspend", "", "", true)
	action("c", "approve", "quality", "", false)
	action("manager", "resume", "", "", true)
	action("c", "approve", "quality", "", true)
	if flow.Stage != 1 || flow.Status != "active" {
		t.Fatal(flow)
	}
	action("lead", "approve", "low", "", false)
	action("director", "approve", "high", "", true)
	if flow.Status != "approved" || len(flow.History) != flow.Revision || !slices.Contains(flow.Files, "proof") {
		t.Fatal(flow)
	}
	action("manager", "cancel", "", "", false)
}
func TestWorkflowCorrections(t *testing.T) {
	d := reviewers()
	now := instant("2026-01-01T00:00:00Z")
	w := matrix()
	newFlow := func() Flow {
		f, err := w.Start("order", d["owner"].Principal, now, Facts{"amount": "1"})
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	flow := newFlow()
	apply := func(id, kind, group, target string, want bool) {
		t.Helper()
		cmd := FlowCommand{Kind: kind, Group: group, Target: target, Reason: "documented", Facts: Facts{"amount": "700"}}
		err := flow.Apply(d[id].Principal, d, flow.Revision, now, cmd, nil)
		if (err == nil) != want {
			t.Fatal(kind, err)
		}
	}
	apply("manager", "assign", "legal", "b", false)
	apply("manager", "assign", "legal", "lawyer", true)
	apply("manager", "remind", "legal", "lawyer", true)
	apply("lawyer", "return", "legal", "", true)
	apply("b", "resubmit", "", "", false)
	apply("owner", "resubmit", "", "", true)
	if flow.Plan[1].Groups[0].ID != "high" {
		t.Fatal("stale routing")
	}
	apply("a", "claim", "quality", "", true)
	apply("manager", "escalate", "quality", "b", true)
	apply("manager", "assign", "quality", "c", true)
	apply("d", "approve", "quality", "", false)
	before := flow.Revision
	next := matrix()
	next.Version = 2
	if flow.Migrate(d["owner"].Principal, before, now, next, "upgrade") == nil {
		t.Fatal("unprivileged migration")
	}
	if err := flow.Migrate(d["manager"].Principal, before, now, next, "upgrade"); err != nil {
		t.Fatal(err)
	}
	if flow.Workflow.Version != 2 || flow.Revision == before {
		t.Fatal("migration not recorded")
	}
	apply("owner", "withdraw", "", "", true)
	if flow.Status != "withdrawn" {
		t.Fatal(flow)
	}
	flow = newFlow()
	apply("manager", "cancel", "", "", true)
	if flow.Status != "cancelled" {
		t.Fatal(flow)
	}
	flow = newFlow()
	apply("a", "reject", "quality", "", true)
	if flow.Status != "rejected" {
		t.Fatal(flow)
	}
	flow = newFlow()
	if flow.Apply(d["a"].Principal, d, flow.Revision, now, FlowCommand{Kind: "approve", Group: "quality"}, nil) == nil {
		t.Fatal("missing reason")
	}
	if flow.Apply(d["a"].Principal, d, 0, now, FlowCommand{Kind: "approve", Group: "quality", Reason: "ok"}, nil) == nil {
		t.Fatal("stale decision")
	}
}
func TestWorkflowRace(t *testing.T) {
	d := reviewers()
	now := instant("2026-01-01T00:00:00Z")
	flow, _ := matrix().Start("order", d["owner"].Principal, now, Facts{"amount": "1"})
	var repo FlowStore
	if err := repo.Insert(flow); err != nil {
		t.Fatal(err)
	}
	var won atomic.Int32
	var wg sync.WaitGroup
	for _, id := range []string{"a", "b", "c"} {
		wg.Go(func() {
			if _, err := repo.Command(d[id].Principal, d, "order", 1, now, FlowCommand{Kind: "claim", Group: "quality", Reason: "claim"}, nil); err == nil {
				won.Add(1)
			}
		})
	}
	wg.Wait()
	if won.Load() != 1 {
		t.Fatal(won.Load())
	}
}

func TestWorkflowDelegatedSeat(t *testing.T) {
	d := reviewers()
	now := instant("2026-01-01T00:00:00Z")
	f, _ := matrix().Start("order", d["owner"].Principal, now, Facts{"amount": "1"})
	for _, c := range []FlowCommand{{Kind: "claim"}, {Kind: "delegate", Target: "b", Until: now.Add(time.Hour)}, {Kind: "approve"}} {
		c.Group = "quality"
		c.Reason = "approval"
		id := "a"
		if c.Kind == "approve" {
			id = "b"
		}
		if err := f.Apply(d[id].Principal, d, f.Revision, now, c, nil); err != nil {
			t.Fatal(err)
		}
	}
	if f.Apply(d["a"].Principal, d, f.Revision, now, FlowCommand{Kind: "approve", Group: "quality", Reason: "duplicate seat"}, nil) == nil {
		t.Fatal("delegator voted again")
	}
}
