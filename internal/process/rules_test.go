package process

import (
	"strings"
	"testing"
	"time"
)

func library() Table {
	return Table{
		{ID: "base", When: []Condition{{"active", "eq", "yes"}}, Priority: 1, Score: 2, Result: "review"},
		{ID: "low", When: []Condition{{"limit", "lt", "9007199254740993.01"}}, Needs: []string{"base"}, Priority: 2, Score: 3, Result: "eligible"},
		{ID: "high", When: []Condition{{"limit", "gte", "9007199254740993.01"}}, Needs: []string{"base"}, Priority: 3, Score: 9, Result: "escalate"},
	}
}
func TestRuleDecisions(t *testing.T) {
	table := library()
	facts := Facts{"active": "yes", "limit": "9007199254740993.00"}
	d, err := table.Simulate(facts)
	if err != nil || d.Result != "eligible" || d.Score != 5 || d.Rule != "low" || len(d.Trace) != 3 || d.Trace[1].Rule != "low" || !d.Trace[1].Matched || d.Trace[2].Matched {
		t.Fatal(d, err)
	}
	fixtures := []RuleFixture{{facts, "eligible", 5}, {Facts{"active": "yes", "limit": "9007199254740993.01"}, "escalate", 11}, {Facts{"active": "no", "limit": "0"}, "", 0}}
	if err := table.Check(fixtures); err != nil {
		t.Fatal(err)
	}
	fixtures[0].Score = 10
	if table.Check(fixtures) == nil {
		t.Fatal("incorrect fixture passed")
	}
	for _, bad := range []string{"NaN", "1.0e5", "-", "1/2", ""} {
		if _, err := table.Simulate(Facts{"active": "yes", "limit": bad}); err == nil {
			t.Fatal(bad)
		}
	}
	if _, err := table.Simulate(Facts{"active": "yes"}); err == nil {
		t.Fatal("missing input accepted")
	}
	for _, edit := range []func(Table){
		func(r Table) { r[0].Needs = []string{"high"} },
		func(r Table) { r[1].Needs = []string{"other"} },
		func(r Table) { r[1].ID = "high" },
		func(r Table) { r[1].When[0].Op = "eval" },
		func(r Table) { r[1].Priority = 3; r[1].When = r[2].When },
	} {
		invalid := library()
		edit(invalid)
		if invalid.Validate() == nil {
			t.Fatal("rule conflict", invalid)
		}
	}
}
func TestRuleReplay(t *testing.T) {
	h := History[Table]{Tenant: "east", Resource: "rates"}
	at := instant("2026-01-01T00:00:00Z")
	after := at.Add(time.Hour)
	writer := Principal{ID: "creator", Tenant: "east", Permissions: []string{"rates:propose"}}
	checker := Principal{ID: "checker", Tenant: "east", Permissions: []string{"rates:approve", "rates:run", "rates:override"}}
	table := library()
	for n, when := range []time.Time{at, after} {
		if err := table.Propose(&h, writer, when, Interval{From: at}, n, "rates"); err != nil {
			t.Fatal(err)
		}
		if err := h.Review(checker, when, true, "approved"); err != nil {
			t.Fatal(err)
		}
		table[1].Result = "defer"
	}
	facts := Facts{"active": "yes", "limit": "2"}
	if _, err := Evaluate(h, writer, facts, at, after); err == nil {
		t.Fatal("missing permission")
	}
	current, err := Evaluate(h, checker, facts, at, after)
	if err != nil || current.Version != 2 || current.Result != "defer" {
		t.Fatal(current, err)
	}
	old, err := Evaluate(h, checker, facts, at, at)
	if err != nil || old.Version != 1 || old.Result != "eligible" {
		t.Fatal(old, err)
	}
	for _, p := range []Principal{writer, checker, {ID: "ai", Automated: true, Tenant: "east", Permissions: checker.Permissions}} {
		if _, err := old.Override(p, after, "review", "manual"); err == nil {
			t.Fatal("unauthorized override")
		}
	}
	supervisor := Principal{ID: "senior", Tenant: "east", Permissions: checker.Permissions}
	if _, err := old.Override(supervisor, after, "review", " "); err == nil {
		t.Fatal("unjustified override")
	}
	changed, err := old.Override(supervisor, after, "review", "documented exception")
	if err != nil || changed.Original != "eligible" || changed.Result != "review" || changed.Reason == "" || changed.Reviewer != "senior" || old.Result != "eligible" {
		t.Fatal(changed, err)
	}
}

func TestDecisionXML(t *testing.T) {
	xml := `<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="d" name="rules" namespace="urn:rules"><decision id="risk" name="risk"><decisionTable id="t" hitPolicy="UNIQUE"><input id="i"><inputExpression typeRef="number"><text>total</text></inputExpression></input><output id="o" name="band" typeRef="string"/><rule id="large"><inputEntry><text>&gt;= 50</text></inputEntry><outputEntry><text>"high"</text></outputEntry></rule><rule id="small"><inputEntry><text>&lt; 50</text></inputEntry><outputEntry><text>"low"</text></outputEntry></rule></decisionTable></decision></definitions>`
	rules, err := ImportDMN(strings.NewReader(xml))
	if err != nil {
		t.Fatal(err)
	}
	if err := rules.Check([]RuleFixture{{Facts{"total": "50"}, "high", 0}, {Facts{"total": "49.99"}, "low", 0}}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{strings.Replace(xml, "UNIQUE", "COLLECT", 1), strings.Replace(xml, "&gt;= 50", "exec()", 1), strings.Replace(xml, "<input id", "<script/><input id", 1), xml + xml} {
		if _, err := ImportDMN(strings.NewReader(bad)); err == nil {
			t.Fatal("accepted unsupported DMN")
		}
	}
}
