package process

import (
	"testing"
	"time"
)

func TestServiceLevels(t *testing.T) {
	start := instant("2026-03-10T09:00:00-04:00")
	policy := ServiceLevel{Name: "review", Version: 1, Target: 2 * time.Hour, Grace: 15 * time.Minute, EscalateAfter: time.Hour}
	calendar := weekday()
	watch, err := policy.Begin("file-1", calendar, start)
	if err != nil {
		t.Fatal(err)
	}
	calendar.Week[time.Tuesday] = nil
	if !watch.Due.Equal(start.Add(2 * time.Hour)) {
		t.Fatal(watch)
	}
	pause := SLACommand{Kind: "pause", Actor: "owner", Reason: "waiting", At: start.Add(30 * time.Minute)}
	if _, _, err := watch.Apply(pause); err == nil {
		t.Fatal("unprivileged pause")
	}
	pause.Permissions = []string{"sla:pause"}
	stopped, events, err := watch.Apply(pause)
	if err != nil || len(events) != 1 || events[0].Reason != "waiting" || stopped.PausedAt.IsZero() || !watch.PausedAt.IsZero() {
		t.Fatal(stopped, events, err)
	}
	if _, _, err := stopped.Apply(pause); err == nil {
		t.Fatal("double pause")
	}
	resumed, _, err := stopped.Apply(SLACommand{Kind: "resume", Actor: "owner", Permissions: []string{"sla:resume"}, At: start.Add(90 * time.Minute), Reason: "received"})
	if err != nil || !resumed.Due.Equal(start.Add(3*time.Hour)) {
		t.Fatal(resumed, err)
	}
	tick := SLACommand{Kind: "tick", Actor: "scheduler", Permissions: []string{"sla:tick"}, At: start.Add(2 * time.Hour)}
	escalated, events, err := resumed.Apply(tick)
	if err != nil || len(events) != 1 || events[0].Kind != "sla.escalated" {
		t.Fatal(events, err)
	}
	tick.At = start.Add(4*time.Hour + 15*time.Minute)
	grace, events, err := escalated.Apply(tick)
	if err != nil || len(events) != 0 {
		t.Fatal("grace inclusive", events, err)
	}
	tick.At = tick.At.Add(time.Second)
	late, events, err := grace.Apply(tick)
	if err != nil || len(events) != 1 || events[0].Kind != "sla.breached" || events[0].ID != "file-1" {
		t.Fatal(events, err)
	}
	if _, events, err := late.Apply(tick); err != nil || len(events) != 0 {
		t.Fatal("duplicate breach")
	}
	tick.Kind = "complete"
	tick.Permissions = []string{"sla:complete"}
	done, _, err := late.Apply(tick)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := done.Apply(tick); err == nil {
		t.Fatal("completed twice")
	}
	tick.At = start.Add(time.Hour)
	timely, _, err := watch.Apply(tick)
	if err != nil {
		t.Fatal(err)
	}
	report := Compliance([]SLAState{done, timely, stopped})
	if report.Breached != 1 || report.Met != 1 || report.Pending != 1 || report.Paused != 1 {
		t.Fatal(report)
	}
}

func TestSLAExceptions(t *testing.T) {
	start := instant("2026-03-10T09:00:00-04:00")
	policy := ServiceLevel{Name: "review", Version: 1, Target: time.Hour}
	state, err := policy.Begin("x", weekday(), start)
	if err != nil {
		t.Fatal(err)
	}
	request := SLACommand{Kind: "request", By: time.Hour, Actor: "author", Reason: "approved grounds", Permissions: []string{"sla:request"}, At: start}
	pending, _, err := state.Apply(request)
	if err != nil || !pending.Due.Equal(state.Due) {
		t.Fatal(err)
	}
	decision := SLACommand{Kind: "extend", At: start, Actor: "author", Permissions: []string{"sla:extend"}, Reason: "agree"}
	if _, _, err := pending.Apply(decision); err == nil {
		t.Fatal("self approval")
	}
	decision.Actor = "reviewer"
	decision.Permissions = nil
	if _, _, err := pending.Apply(decision); err == nil {
		t.Fatal("unauthorized")
	}
	decision.Permissions = []string{"sla:extend"}
	granted, events, err := pending.Apply(decision)
	if err != nil || !granted.Due.Equal(start.Add(2*time.Hour)) || len(events) != 1 || events[0].Actor != "reviewer" {
		t.Fatal(granted, events, err)
	}
	if _, _, err := granted.Apply(decision); err == nil {
		t.Fatal("replayed approval")
	}
	decision.Kind = "deny"
	decision.Permissions = []string{"sla:deny"}
	denied, _, err := pending.Apply(decision)
	if err != nil || !denied.Due.Equal(state.Due) || denied.Requester != "" {
		t.Fatal(err)
	}
	decision.At = start.Add(-time.Second)
	if _, _, err := pending.Apply(decision); err == nil {
		t.Fatal("backdated decision")
	}
	policy.Grace = -time.Minute
	if _, err := policy.Begin("x", weekday(), start); err == nil {
		t.Fatal("invalid policy")
	}
}
