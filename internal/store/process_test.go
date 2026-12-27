package store_test

import (
	"context"
	"encoding/json"
	"errors"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/process"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"strings"
	"testing"
	"time"
)

func TestServiceLevelDelivery(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { levelContract(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, levelContract) })
}
func levelContract(t *testing.T, driver, dsn string) {
	db, err := store.Open(t.Context(), driver, dsn, nil, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Date(2026, 1, 5, 9, 0, 0, 0, time.UTC)
	cal := process.Calendar{Region: "east", Zone: "UTC", Version: 1, Week: map[time.Weekday][]process.Shift{time.Monday: {{Start: 480, End: 1020}}}}
	policy := process.ServiceLevel{Name: "confidential-review", Version: 1, Target: time.Hour}
	reject := false
	m := app.Module{Apply: func(string, app.Record, app.Record, app.Record) error { return nil }, Authorize: func(app.Record, string, app.Record) bool { return true }, Validate: func(app.Record) error {
		if reject {
			return errors.New("blocked")
		}
		return nil
	}}
	m.Key = "task"
	m.ID = "taskId"
	m.Fields = map[string]schema.Field{"watch": {Type: "string", Internal: true, Classification: "confidential", ReadPermission: "task:admin"}}
	m.CustomActions = map[string]schema.Action{}
	m.Hooks = map[string]app.ActionHook{}
	for _, op := range []string{"begin", "tick"} {
		m.CustomActions[op] = schema.Action{Target: "record"}
		m.Hooks[op] = func(c *app.ActionContext) error { return c.ServiceLevel("watch", op, policy, cal, 0) }
	}
	svc := app.New(db, []app.Module{m}, app.Auth{}).WithRecordSources(func() time.Time { return now }, func() string { return "t1" })
	call := func(kind string) error {
		id := "t1"
		if kind == "create" {
			id = ""
		}
		_, _, err := svc.Execute(t.Context(), app.Request{Module: m, Route: schema.Route{Action: kind, Event: "TASK_" + strings.ToUpper(kind)}, ID: id, Actor: app.Record{"userId": "u"}, Grants: []string{"sla:" + kind}, Items: []app.Record{{}}})
		return err
	}
	for _, op := range []string{"create", "begin"} {
		if err := call(op); err != nil {
			t.Fatal(op, err)
		}
	}
	now = now.Add(2 * time.Hour)
	reject = true
	if call("tick") == nil {
		t.Fatal("failed validation committed")
	}
	reject = false
	for range 2 {
		if err := call("tick"); err != nil {
			t.Fatal(err)
		}
	}
	count := map[string]int{}
	for {
		sent, err := db.Deliver(t.Context(), now, func(_ context.Context, msg app.Message) error {
			raw, _ := json.Marshal(msg)
			if strings.Contains(string(raw), "confidential-review") || msg.ID != "t1" {
				t.Fatal("unsafe delivery", msg.Name)
			}
			count[msg.Name]++
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if !sent {
			break
		}
	}
	if count["TASK_TICK"] != 2 || count["sla.started"] != 1 || count["sla.breached"] != 1 {
		t.Fatal(count)
	}
}

func TestBusinessActions(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { businessContract(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, businessContract) })
}
func businessContract(t *testing.T, driver, dsn string) {
	db, err := store.Open(t.Context(), driver, dsn, nil, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Date(2026, 1, 5, 9, 0, 0, 0, time.UTC)
	m := app.Module{Apply: func(string, app.Record, app.Record, app.Record) error { return nil }, Authorize: func(app.Record, string, app.Record) bool { return true }, Validate: func(app.Record) error { return nil }}
	m.Key = "task"
	m.ID = "taskId"
	m.Fields = map[string]schema.Field{"review": {Type: "string", Internal: true, Classification: "confidential", ReadPermission: "task:admin", WritePermission: "task:admin"}}
	w := process.Workflow{Name: "request", Version: 1, Stages: []process.Stage{{ID: "check", Groups: []process.ReviewGroup{{ID: "audit", Permission: "task:review", Quorum: 1}}}}}
	users := process.Directory{}
	for _, id := range []string{"owner", "checker"} {
		users[id] = process.Worker{Principal: process.Principal{ID: id, Tenant: "east", Permissions: []string{"task:review"}}}
	}
	h := process.History[process.Register]{Resource: "codes", Tenant: "east"}
	reg := process.Register{"A": {Code: "A", Label: "Alpha", Active: true}}
	if err := reg.Propose(&h, process.Principal{ID: "writer", Tenant: "east", Permissions: []string{"codes:propose"}}, now, process.Interval{From: now}, 0, "publish"); err != nil {
		t.Fatal(err)
	}
	if err := h.Review(process.Principal{ID: "checker", Tenant: "east", Permissions: []string{"codes:approve"}}, now, true, "verified"); err != nil {
		t.Fatal(err)
	}
	m.CustomActions = map[string]schema.Action{"submit": {Target: "record"}, "approve": {Target: "record"}, "codes": {Target: "query"}}
	m.Hooks = map[string]app.ActionHook{
		"submit": func(c *app.ActionContext) error { return c.StartProcess("review", w, process.Facts{"total": "25"}) },
		"approve": func(c *app.ActionContext) error {
			c.Actor["userId"] = "checker"
			return c.ProcessDecision("review", users, 1, process.FlowCommand{Kind: "approve", Group: "audit", Reason: "reviewed"}, nil)
		},
		"codes": func(c *app.ActionContext) error { return c.ReferenceCodes(h) },
	}
	svc := app.New(db, []app.Module{m}, app.Auth{}).WithRecordSources(func() time.Time { return now }, func() string { return "t1" })
	call := func(kind, user, tenant, typ string, want bool, grants ...string) {
		t.Helper()
		id := "t1"
		if kind == "create" || kind == "codes" {
			id = ""
		}
		data, _, err := svc.Execute(t.Context(), app.Request{Module: m, Route: schema.Route{Action: kind, Event: "TASK_" + strings.ToUpper(kind)}, ID: id, Actor: app.Record{"userId": user, "tenantId": tenant, "principalType": typ}, Grants: grants, Items: []app.Record{{}}})
		if (err == nil) != want {
			t.Fatal(kind, user, err)
		}
		if err == nil {
			raw, _ := json.Marshal(data)
			if strings.Contains(string(raw), "reviewed") || strings.Contains(string(raw), "total") {
				t.Fatal("private workflow returned")
			}
			if kind == "codes" && (!strings.Contains(string(raw), "Alpha") || !strings.Contains(string(raw), `"schemaVersion":1`)) {
				t.Fatal("unversioned response")
			}
		}
	}
	call("create", "owner", "east", "human", true)
	call("submit", "owner", "east", "human", true, "flow:submit")
	call("approve", "owner", "east", "human", false, "flow:act", "task:review")
	call("approve", "checker", "east", "service", false, "flow:act", "task:review")
	call("approve", "checker", "west", "human", false, "flow:act", "task:review")
	call("approve", "checker", "east", "human", false, "flow:act")
	call("approve", "checker", "east", "human", true, "flow:act", "task:review")
	call("approve", "checker", "east", "human", false, "flow:act", "task:review")
	call("codes", "client", "east", "service", false)
	call("codes", "client", "west", "service", false, "codes:read")
	call("codes", "client", "east", "service", true, "codes:read")
}
