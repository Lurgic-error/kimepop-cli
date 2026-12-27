package process

import (
	"testing"
	"time"
)

func people() Directory {
	d := Directory{}
	for _, id := range []string{"owner", "a", "b", "c", "d", "manager"} {
		p := Principal{ID: id, Tenant: "east", Roles: []string{"reviewer"}, Departments: []string{"desk"}, Permissions: []string{"task:work", "review"}}
		if id == "manager" {
			p.Permissions = []string{"task:manage", "flow:manage"}
		}
		if id == "owner" {
			p.Permissions = []string{"flow:submit", "review", "task:work"}
		}
		d[id] = Worker{Principal: p}
	}
	return d
}
func TestWorkQueue(t *testing.T) {
	at := instant("2026-01-01T00:00:00Z")
	dir := people()
	q := Queue{Tenant: "east"}
	manager := dir["manager"].Principal
	add := func(id string, priority int, needs ...string) {
		t.Helper()
		err := q.Add(manager, Task{ID: id, Department: "desk", Role: "reviewer", Maker: "owner", Priority: priority, Depends: needs, Checklist: []string{"check"}, NeedsProof: true, Due: at.Add(time.Hour)}, at)
		if err != nil {
			t.Fatal(err)
		}
	}
	add("base", 3)
	add("later", 9, "base")
	add("second", 4)
	add("third", 6)
	if err := q.Add(manager, Task{ID: "missing", Depends: []string{"none"}}, at); err == nil {
		t.Fatal("missing dependency")
	}
	a := dir["a"].Principal
	if list := q.Inbox(a, dir, "shared", at); len(list) != 3 || list[0].ID != "third" {
		t.Fatal(list)
	}
	if list := q.Inbox(a, dir, "desk", at); len(list) != 3 {
		t.Fatal(list)
	}
	apply := func(p Principal, id, op, to string, want bool) {
		t.Helper()
		action := TaskCommand{Kind: op, Target: to, Reason: "progress"}
		if op == "attach" {
			action.File = to
		}
		err := q.Change(p, dir, id, action, at, func(p Principal, record, file string) bool { return record == "base" && file == "doc" })
		if (err == nil) != want {
			t.Fatal(id, op, err)
		}
	}
	apply(a, "later", "claim", "", false)
	apply(dir["owner"].Principal, "base", "claim", "", false)
	apply(a, "base", "claim", "", true)
	b := dir["b"].Principal
	apply(b, "base", "claim", "", false)
	apply(a, "base", "accept", "", true)
	apply(a, "base", "complete", "", false)
	apply(a, "base", "comment", "", true)
	apply(a, "base", "attach", "wrong", false)
	apply(a, "base", "attach", "doc", true)
	apply(a, "base", "check", "check", true)
	apply(a, "base", "complete", "", true)
	if len(q.Inbox(b, dir, "shared", at)) != 3 {
		t.Fatal("dependency stayed blocked")
	}
	apply(manager, "later", "roundRobin", "", true)
	apply(manager, "second", "roundRobin", "", true)
	if q.Tasks["later"].Assigned != "a" || q.Tasks["second"].Assigned != "b" {
		t.Fatal("rotation")
	}
	c := dir["c"]
	c.Absent = Interval{at, at.Add(time.Hour)}
	dir["c"] = c
	apply(manager, "third", "leastBusy", "", true)
	if q.Tasks["third"].Assigned != "d" || len(q.Inbox(a, dir, "mine", at)) != 1 {
		t.Fatal("load distribution")
	}
	apply(a, "later", "reject", "", true)
	apply(manager, "later", "assign", "b", true)
	apply(manager, "later", "assign", "c", false)
	at = at.Add(2 * time.Hour)
	apply(manager, "later", "escalate", "c", true)
	apply(manager, "later", "remind", "", true)
	if q.Tasks["later"].Assigned != "c" || len(q.Tasks["later"].History) < 6 {
		t.Fatal("escalation")
	}
	if stats, err := q.Stats(manager, at); err != nil || stats.Done != 1 || stats.Overdue != 3 {
		t.Fatal(stats, err)
	}
	a.Tenant = "west"
	if len(q.Inbox(a, dir, "desk", at)) != 0 {
		t.Fatal("tenant leak")
	}
	apply(a, "second", "accept", "", false)
}
