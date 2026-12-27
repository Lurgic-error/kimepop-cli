package application

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/process"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestDeadlineAction(t *testing.T) {
	now := time.Date(2026, 1, 5, 9, 0, 0, 0, time.UTC)
	cal := process.Calendar{Region: "east", Zone: "UTC", Version: 1, Week: map[time.Weekday][]process.Shift{time.Monday: {{Start: 480, End: 1020}}}}
	policy := process.ServiceLevel{Name: "review", Version: 1, Target: time.Hour}
	row := Record{"id": "t1", "version": 1}
	actor := Record{"userId": "reviewer"}
	m := Module{Apply: func(_ string, r, _, _ Record) error {
		if _, ok := r["watch"]; ok {
			t.Fatal("exposed protected field")
		}
		return nil
	}, Authorize: func(Record, string, Record) bool { return true }}
	m.ID = "id"
	m.Key = "task"
	m.Fields = map[string]schema.Field{"watch": {Type: "string", Internal: true, Classification: "confidential", ReadPermission: "task:admin"}}
	m.CustomActions = map[string]schema.Action{"check": {Target: "record"}}
	route := schema.Route{Action: "check"}
	svc := New(&memoryUnit{}, []Module{m}, Auth{}).WithRecordSources(func() time.Time { return now }, nil)
	kind := "begin"
	m.Hooks = map[string]ActionHook{"check": func(ctx *ActionContext) error {
		ctx.Actor["userId"] = "spoof"
		return ctx.ServiceLevel("watch", kind, policy, cal, 0)
	}}
	call := func() (*ActionContext, error) { return svc.runAction(&memoryUnit{}, m, route, row, Record{}, actor) }
	if _, err := call(); err == nil || row["watch"] != nil {
		t.Fatal("unprivileged access")
	}
	svc.grants = []string{"sla:begin"}
	ctx, err := call()
	if err != nil || !strings.Contains(text(row, "watch"), "review") || len(ctx.Events) != 1 || ctx.Events[0].Name != "sla.started" || public(m, row, false)["watch"] != nil {
		t.Fatal(err)
	}
	if _, err := call(); err == nil {
		t.Fatal("reset active watch")
	}
	state := row["watch"]
	kind = "tick"
	now = now.Add(2 * time.Hour)
	if _, err := call(); err == nil || row["watch"] != state {
		t.Fatal("cross-action grant")
	}
	svc.grants = []string{"sla:tick"}
	ctx, err = call()
	if err != nil || len(ctx.Events) != 1 || ctx.Events[0].Name != "sla.breached" || len(ctx.Events[0].Entity) != 1 || ctx.Events[0].Entity["id"] != "t1" {
		t.Fatal(err, ctx)
	}
	ctx, err = call()
	if err != nil || len(ctx.Events) != 0 {
		t.Fatal("repeated notification")
	}
	row["id"] = "t2"
	if _, err := call(); err == nil {
		t.Fatal("cross-record state")
	}
	row["id"] = "t1"
	m.Fields["watch"] = schema.Field{Type: "string"}
	if _, err := call(); err == nil {
		t.Fatal("client-writable state")
	}
}

func TestNoMachineDeadlineApproval(t *testing.T) {
	now := time.Date(2026, 1, 5, 9, 0, 0, 0, time.UTC)
	cal := process.Calendar{Region: "east", Zone: "UTC", Version: 1, Week: map[time.Weekday][]process.Shift{time.Monday: {{Start: 480, End: 1020}}}}
	policy := process.ServiceLevel{Name: "review", Version: 1, Target: time.Hour}
	initial, _ := policy.Begin("t1", cal, now)
	pending, _, err := initial.Apply(process.SLACommand{Kind: "request", Actor: "maker", Permissions: []string{"sla:request"}, Reason: "delay", At: now, By: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(pending)
	m := Module{}
	m.ID = "id"
	m.Fields = map[string]schema.Field{"watch": {Type: "string", Internal: true, Classification: "confidential", ReadPermission: "task:admin", WritePermission: "task:admin"}}
	ctx := ActionContext{app: Service{grants: []string{"sla:extend"}, recordClock: func() time.Time { return now }}, principal: Record{"userId": "service", "principalType": "service"}, Input: Record{"reason": "approved"}, state: &processFields{module: m, source: Record{"id": "t1", "watch": string(data)}, writes: Record{}}}
	if ctx.ServiceLevel("watch", "extend", policy, cal, 0) == nil {
		t.Fatal("service approved extension")
	}
	ctx.principal = Record{"userId": "checker", "principalType": "human"}
	if err := ctx.ServiceLevel("watch", "extend", policy, cal, 0); err != nil {
		t.Fatal(err)
	}
}
