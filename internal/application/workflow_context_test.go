package application

import (
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestContextRulesUseAuthoritativeSnapshots(t *testing.T) {
	var m Module
	m.Key, m.ID = "sample", "sampleId"
	m.Fields = map[string]schema.Field{"quantity": {Type: "integer"}, "password": {Type: "string"}}
	m.WorkflowPolicy = &schema.WorkflowPolicy{Version: 1, Rules: []schema.WorkflowRule{{ID: "limited", OnWrite: true, Condition: schema.WorkflowCondition{All: []schema.WorkflowCondition{
		{Field: "@actor.organizationId", Op: "eq", Value: "northern"},
		{Field: "@actor.principalType", Op: "eq", Value: "human"},
		{Field: "@command.action", Op: "eq", Value: "update"},
		{Field: "@previous.status", Op: "eq", Value: "open"},
		{Field: "quantity", Op: "lte", CompareField: "@previous.quantity"},
	}}}}}
	if err := m.ValidateWorkflow(); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"@actor.password", "@actor.grants", "@previous.password", "@input.unknown", "@previous.@actor.userId"} {
		cond := &m.WorkflowPolicy.Rules[0].Condition.All[0]
		old := cond.Field
		cond.Field = bad
		if m.ValidateWorkflow() == nil {
			t.Error("accepted protected or unknown context", bad)
		}
		cond.Field = old
	}
	const stamp = "2026-01-02T03:04:05Z"
	rule := &m.WorkflowPolicy.Rules[0]
	rule.Condition = schema.WorkflowCondition{Any: []schema.WorkflowCondition{{Field: "@command.action", Op: "eq", Value: "create"}, rule.Condition}}
	for _, tc := range []struct {
		org, kind, action string
		qty               int
		ok                bool
	}{
		{"northern", "human", "update", 10, true}, {"northern", "human", "update", 11, false}, {"northern", "service", "update", 10, false},
		{"southern", "human", "update", 10, false}, {"", "human", "update", 10, false}, {"northern", "human", "archive", 10, false},
	} {
		actor := Record{"userId": "one", "organizationId": tc.org, "principalType": tc.kind}
		prior := Record{"sampleId": "case", "status": "open", "quantity": 10, "lastModifiedAt": stamp}
		if _, err := (Service{}).enforceWorkflow(m, nil, prior, actor, nil, "create", "", stamp, nil); err != nil {
			t.Fatal(err)
		}
		next := Record{"sampleId": "case", "status": "open", "quantity": tc.qty, "@actor.organizationId": "northern", "@previous.quantity": 100}
		_, err := (Service{}).enforceWorkflow(m, prior, next, actor, nil, tc.action, "", stamp, nil)
		if (err == nil) != tc.ok {
			t.Errorf("case %+v: %v", tc, err)
		}
		if _, exists := next["@command.action"]; exists {
			t.Fatal("derived facts leaked into the write")
		}
	}
}

func TestRelatedWorkflowAccess(t *testing.T) {
	var subject, target Module
	subject.Fields = map[string]schema.Field{"prior": {Type: "ref", To: "claim"}}
	target.Key = "claim"
	target.Routes = []schema.Route{{Action: "find", Permission: "claim:read"}}
	target.Authorize = func(actor Record, action string, row Record) bool {
		return action == "find" && actor["userId"] == row["owner"]
	}
	key := "@related.prior.status"
	c := schema.WorkflowCondition{Not: &schema.WorkflowCondition{Field: key, Op: "eq", Value: "draft"}}
	actor := Record{"userId": "user"}
	for _, tc := range []struct {
		owner    string
		grant    bool
		archived bool
		allowed  bool
	}{
		{"user", true, false, true}, {"other", true, false, false}, {"user", false, false, false}, {"user", true, true, false},
	} {
		a := Service{modules: []Module{target}}
		if tc.grant {
			a.grants = []string{"claim:read"}
		}
		tx := &memoryUnit{record: Record{"owner": tc.owner, "status": "submitted", "isArchived": tc.archived}}
		facts := workflowFacts(Record{"prior": "1", key: "forged"}, nil, actor, nil, "update")
		err := a.bindRelatedStatus(tx, subject, actor, facts, c)
		if tc.allowed && (err != nil || facts[key] != "submitted") {
			t.Fatal("missing status", err)
		}
		if !tc.allowed && (err != forbidden || facts[key] != nil) {
			t.Fatal("unexpected related access", err)
		}
	}
}

func TestWorkflowFieldError(t *testing.T) {
	var m Module
	m.Fields = map[string]schema.Field{"endorsement": {Type: "string"}}
	m.WorkflowPolicy = &schema.WorkflowPolicy{Version: 1, Rules: []schema.WorkflowRule{{ID: "proof", OnWrite: true, Condition: schema.WorkflowCondition{Field: "endorsement", Op: "present"}}}}
	_, err := (Service{}).enforceWorkflow(m, nil, Record{}, Record{"userId": "user"}, nil, "create", "", "2026-12-24T12:00:00Z", nil)
	if problem, ok := err.(Problem); !ok || problem.Code != "BUSINESS_RULE_ERROR" || problem.Field != "endorsement" {
		t.Fatalf("missing public field in rule diagnostic: %#v", err)
	}
}
