package process

import (
	"slices"
	"testing"
	"time"
)

func chart() Organization {
	o := Organization{Tenant: "east", Nodes: map[string]Office{}, Positions: map[string]Position{}, Employees: map[string]Employee{}}
	parent := ""
	for _, kind := range []string{"organization", "institution", "directorate", "department", "division", "unit", "branch", "regionalOffice", "costCentre"} {
		o.Nodes[kind] = Office{Kind: kind, Name: kind, Parent: parent}
		parent = kind
	}
	o.Nodes["west"] = Office{Kind: "department", Name: "west", Parent: "organization"}
	o.Positions["lead"] = Position{Office: "department", Role: "head", ScopeBelow: true, Permissions: []string{"order:approve"}, Limit: Amount{Currency: "TZS", Minor: 10000}}
	o.Positions["clerk"] = Position{Office: "unit", Role: "writer", ReportsTo: "lead", Permissions: []string{"order:read"}}
	for _, id := range []string{"a", "b", "c"} {
		o.Employees[id] = Employee{Active: true}
	}
	start := instant("2026-01-01T00:00:00Z")
	o.Assignments = []Appointment{{Person: "a", Position: "lead", Valid: Interval{From: start}}, {Person: "b", Position: "clerk", Valid: Interval{From: start}}, {Person: "c", Position: "lead", Acting: true, Valid: Interval{start.AddDate(0, 0, 7), start.AddDate(0, 0, 14)}}}
	return o
}
func TestOrganization(t *testing.T) {
	o := chart()
	jan := func(day int) time.Time { return time.Date(2026, 1, day, 0, 0, 0, 0, time.UTC) }
	if err := o.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		day  int
		lead string
	}{{7, "a"}, {8, "c"}, {14, "c"}, {15, "a"}} {
		if id, ok := o.Supervisor("east", "b", jan(tc.day)); !ok || id != tc.lead {
			t.Fatal(tc, id)
		}
		if id, ok := o.Supervisor("west", "b", jan(tc.day)); ok || id != "" {
			t.Fatal("cross tenant")
		}
		for _, actor := range []string{"a", "c", "b"} {
			got := o.Authorized(Principal{Tenant: "east", ID: actor, Permissions: []string{"order:approve"}}, "costCentre", "order:approve", Amount{"TZS", 10000}, jan(tc.day))
			if got != (actor == tc.lead) {
				t.Fatal(actor, tc)
			}
		}
	}
	lead := Principal{ID: "a", Tenant: "east", Permissions: []string{"order:approve"}}
	for _, limit := range []Amount{{"TZS", 10001}, {"USD", 1}, {"TZS", -1}, {"", 1}} {
		if o.Authorized(lead, "division", "order:approve", limit, jan(7)) {
			t.Fatal(limit)
		}
	}
	if o.Authorized(lead, "west", "order:approve", Amount{"TZS", 100}, jan(7)) {
		t.Fatal("neighbor")
	}
	if !slices.Equal(o.Reviewers("east", "unit", "head", "order:approve", Amount{"TZS", 50}, jan(9)), []string{"c"}) {
		t.Fatal("reviewer selection")
	}
	lead.Permissions = nil
	if o.Authorized(lead, "unit", "order:approve", Amount{"TZS", 100}, jan(7)) {
		t.Fatal("missing grant")
	}
	for _, modify := range []func(Organization){
		func(o Organization) { o.Nodes["institution"] = Office{Kind: "institution", Name: "x", Parent: "unit"} },
		func(o Organization) { x := o.Positions["lead"]; x.ReportsTo = "clerk"; o.Positions["lead"] = x },
		func(o Organization) { o.Assignments[2].Valid.Until = time.Time{} },
		func(o Organization) { delete(o.Employees, "a") },
		func(o Organization) { o.Assignments[1].Position = "lead" },
	} {
		bad := chart()
		modify(bad)
		if bad.Validate() == nil {
			t.Fatal("accepted invalid structure")
		}
	}
}
func TestRestructuring(t *testing.T) {
	author := Principal{Tenant: "east", ID: "manager", Permissions: []string{"org:propose"}}
	checker := Principal{Tenant: "east", ID: "board", Permissions: []string{"org:approve"}}
	start := instant("2026-01-01T00:00:00Z")
	split := start.AddDate(0, 2, 0)
	h := History[Organization]{Tenant: "east", Resource: "org"}
	o := chart()
	for _, period := range []Interval{{start, split}, {From: split}} {
		if err := o.Propose(&h, author, start, period, 0, "approved structure"); err != nil {
			t.Fatal(err)
		}
		if err := h.Review(checker, start, true, "checked"); err != nil {
			t.Fatal(err)
		}
		o.Nodes["division"] = Office{Kind: "division", Name: "division", Parent: "west"}
	}
	before, _ := h.At(start, start)
	after, _ := h.At(split, start)
	if before.Value.Nodes["division"].Parent != "department" || after.Value.Nodes["division"].Parent != "west" {
		t.Fatal("restructure")
	}
	if len(after.Value.Reviewers("east", "unit", "head", "order:approve", Amount{"TZS", 100}, split)) > 0 {
		t.Fatal("former manager retained access")
	}
}
