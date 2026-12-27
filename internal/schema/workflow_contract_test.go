package schema

import (
	"encoding/json"
	"slices"
	"testing"
	"time"
)

func timedReview() Module {
	m := reviewedCase()
	m.Actions = []string{"find", "changeStatus"}
	m.Fields["requested"] = Field{Type: "decimal"}
	m.Fields["lines"] = Field{Type: "decimal", Array: true}
	m.Fields["due"] = Field{Type: "dateOnly"}
	m.Fields["signed"] = Field{Type: "boolean"}
	m.Fields["stamp"] = Field{Type: "timestamp"}
	from := 1
	m.WorkflowPolicy = &WorkflowPolicy{Version: 2, MigrateFrom: &from,
		Calendar: &WorkflowCalendar{Weekdays: []int{1, 2, 3, 4, 5}, Holidays: []string{"2026-12-25"}},
		Rules: []WorkflowRule{{ID: "valid", Start: "2026-01-01", End: "2026-12-31", Condition: WorkflowCondition{All: []WorkflowCondition{
			{Field: "lines", Calc: "sum", Op: "eq", CompareField: "requested"}, {Field: "due", Op: "afterNow"}, {Field: "signed", Op: "eq", Value: "true"},
		}}}},
		Guards: []WorkflowGuard{{From: "submitted", To: "approved", Role: "finance", Rule: "valid", Required: []string{"title"}, ClaimMinutes: 45, WithinMinutes: 1440, Escalation: "cases:escalate", Reviewers: []WorkflowReview{{Permission: "cases:verify", Count: 2}}}}}
	return m
}

func TestWorkflowReviewDeclaration(t *testing.T) {
	m := timedReview()
	if err := m.ValidateWorkflow(); err != nil {
		t.Fatal(err)
	}
	if !RequireWorkflow(m).HasReviewerClaims() || !slices.Equal(m.WorkflowPolicy.ReviewerGrants(), []string{"cases:escalate", "cases:verify", "role:finance", "workflow:assign", "workflow:human", "workflow:migrate"}) {
		t.Fatal("incorrect claim authorities")
	}
	for name, edit := range map[string]func(*WorkflowPolicy, *WorkflowGuard){
		"same version":           func(p *WorkflowPolicy, g *WorkflowGuard) { p.Version = 1 },
		"missing calendar days":  func(p *WorkflowPolicy, g *WorkflowGuard) { p.Calendar.Weekdays = nil },
		"repeated weekday":       func(p *WorkflowPolicy, g *WorkflowGuard) { p.Calendar.Weekdays = []int{1, 1} },
		"fake holiday":           func(p *WorkflowPolicy, g *WorkflowGuard) { p.Calendar.Holidays = []string{"2026-02-29"} },
		"inverted window":        func(p *WorkflowPolicy, g *WorkflowGuard) { p.Rules[0].Start = "2027-01-01" },
		"missing rule":           func(p *WorkflowPolicy, g *WorkflowGuard) { g.Rule = "withdrawn" },
		"unreachable transition": func(p *WorkflowPolicy, g *WorkflowGuard) { g.From = "draft" },
		"empty guard":            func(p *WorkflowPolicy, g *WorkflowGuard) { *g = WorkflowGuard{From: g.From, To: g.To} },
		"protected requirement":  func(p *WorkflowPolicy, g *WorkflowGuard) { g.Required = []string{"private"} },
		"ambiguous evidence":     func(p *WorkflowPolicy, g *WorkflowGuard) { g.Evidence = "title"; g.Signature = "title" },
		"numeric signature":      func(p *WorkflowPolicy, g *WorkflowGuard) { g.Signature = "requested" },
		"deadline before start":  func(p *WorkflowPolicy, g *WorkflowGuard) { g.AfterMinutes = g.WithinMinutes },
		"privileged role":        func(p *WorkflowPolicy, g *WorkflowGuard) { g.Role = "delete" },
		"coordination authority": func(p *WorkflowPolicy, g *WorkflowGuard) { g.Reviewers[0].Permission = "workflow:assign" },
		"parallel claim":         func(p *WorkflowPolicy, g *WorkflowGuard) { g.Parallel = true },
		"duplicate vote group":   func(p *WorkflowPolicy, g *WorkflowGuard) { g.Reviewers = append(g.Reviewers, g.Reviewers[0]) },
		"excessive reviewers": func(p *WorkflowPolicy, g *WorkflowGuard) {
			g.Reviewers = append(g.Reviewers, WorkflowReview{Permission: "cases:audit", Count: 100})
		},
		"command bypass": func(p *WorkflowPolicy, g *WorkflowGuard) { g.From = "approved"; g.To = "issued" },
	} {
		t.Run(name, func(t *testing.T) {
			m := timedReview()
			p := m.WorkflowPolicy
			edit(p, &p.Guards[0])
			if m.ValidateWorkflow() == nil {
				t.Fatal("accepted inconsistent policy")
			}
		})
	}
	for _, v := range []string{"null", "0", "-1", "1441", "1.5", "true"} {
		var policy WorkflowPolicy
		if json.Unmarshal([]byte(`{"guards":[{"claimMinutes":`+v+`}]}`), &policy) == nil {
			t.Fatal("invalid review lease", v)
		}
	}
}

func TestWorkflowTypedFacts(t *testing.T) {
	m := timedReview()
	p := m.WorkflowPolicy
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	facts := map[string]any{"title": "review", "signed": true, "due": "2026-12-25", "stamp": "2026-12-24T10:00:00Z", "lines": []any{"0.1", "0.2"}, "requested": "0.3"}
	if !m.PassesRule(p.Rules[0], facts, now) {
		t.Fatal("exact sum and dates should pass")
	}
	for _, lines := range []any{nil, []any{"0.1", "bad"}, 42, []any{"0.2"}} {
		facts["lines"] = lines
		if m.PassesRule(p.Rules[0], facts, now) {
			t.Fatal("incomplete sum accepted")
		}
	}
	facts["lines"] = []any{1, int64(2)}
	for _, c := range []WorkflowCondition{
		{Field: "lines", Calc: "count", Op: "gte", Value: "2"},
		{Field: "lines", Calc: "sum", Op: "lte", Value: "3.0"},
		{Field: "stamp", Op: "beforeNow"},
		{Field: "stamp", Op: "lt", Value: "2026-12-25T00:00:00Z"},
		{Field: "due", Op: "gte", Value: "2026-12-25"},
		{Field: "signed", Op: "ne", Value: "false"},
		{Field: "requested", Calc: "add", WithField: "requested", Op: "eq", Value: "0.6"},
		{Field: "requested", Calc: "subtract", WithField: "requested", Op: "eq", Value: "0"},
		{Any: []WorkflowCondition{{Field: "title", Op: "absent"}, {Field: "title", Op: "present"}}},
		{Not: &WorkflowCondition{Field: "title", Op: "null"}},
	} {
		p.Rules[0].Condition = c
		if m.ValidateWorkflow() != nil || !m.PassesRule(p.Rules[0], facts, now) {
			t.Errorf("expected valid fact %v", c)
		}
	}
	for _, c := range []WorkflowCondition{
		{Field: "lines", Op: "eq", Value: "3"},
		{Field: "requested", Calc: "sum", Op: "eq", Value: "3"},
		{Field: "requested", Calc: "divide", WithField: "signed", Op: "eq", Value: "3"},
		{Field: "requested", Calc: "add", WithField: "signed", Op: "eq", Value: "3"},
		{Field: "signed", Op: "eq", Value: "1"},
		{Field: "stamp", Op: "eq", Value: "2026-12-24"},
		{Field: "due", Op: "eq", Value: "2026-02-29"},
		{Field: "title", Op: "lt", Value: "no"},
		{Field: "title", Op: "present", All: []WorkflowCondition{}},
		{Any: []WorkflowCondition{}, All: []WorkflowCondition{}},
		{Any: []WorkflowCondition{{Field: "unknown", Op: "null"}}},
	} {
		p.Rules[0].Condition = c
		if m.ValidateWorkflow() == nil {
			t.Errorf("accepted invalid comparison %v", c)
		}
	}
}

func TestLocalizedValidationContract(t *testing.T) {
	fields := map[string]Field{"region": {Type: "country"}}
	v := Validator{Code: "ZONE", Messages: map[string]string{"en": "Check zone"}, CountryField: "region", Patterns: map[string]string{"TZ": "^[0-9]{4}$", "KE": "^[A-Z]{2}$"}}
	if !v.ValidDefinition(fields) || !v.Accepts(map[string]any{"region": "TZ"}, "1234") || v.Accepts(nil, "1234") || v.Accepts(map[string]any{"region": "KE"}, "1234") {
		t.Fatal("invalid country selection")
	}
	v.Patterns["TZ"] = "["
	if v.ValidDefinition(fields) {
		t.Fatal("invalid expression accepted")
	}
	v.CountryField = "missing"
	if v.ValidDefinition(fields) {
		t.Fatal("missing country field accepted")
	}
	v.Patterns = nil
	v.CountryField = ""
	v.Pattern = "^abc$"
	if !v.ValidDefinition(fields) || !v.Accepts(nil, "abc") || v.Accepts(nil, 23) {
		t.Fatal("single expression")
	}
	v.Messages["en"] = " "
	if v.ValidDefinition(fields) {
		t.Fatal("empty message accepted")
	}
	v.Code = ""
	if v.ValidDefinition(fields) {
		t.Fatal("missing identity")
	}
}
