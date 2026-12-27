package schema

import (
	"encoding/json"
	"testing"
)

func TestEscalationCatalog(t *testing.T) {
	var p WorkflowPolicy
	p.Guards = []WorkflowGuard{{WithinMinutes: 30, Escalation: "claims:escalate"}}
	if grants := p.ReviewerGrants(); len(grants) != 1 || grants[0] != "claims:escalate" {
		t.Fatal("the escalation should publish exactly its business permission")
	}
	for _, name := range []string{"role:update", "user:delegate", "WORKFLOW:assign", "workflow:human", "workflow:future",
		"admin:write", "purpose:approve", "console:read", "roles:read", "claims:*", "claims:read:all", "constructor:x", "hasOwnProperty:a"} {
		p.Guards[0].Escalation = name
		if len(p.ReviewerGrants()) != 0 {
			t.Fatalf("a deadline cannot publish the reserved grant %s", name)
		}
	}
}

func TestReviewClaimPolicy(t *testing.T) {
	valid := func(minutes string, amend func(*Module)) bool {
		raw := `{"version":1,"guards":[{"from":"queued","to":"complete","reviewers":[{"permission":"review:legal","count":1}],"claimMinutes":` + minutes + `}]}`
		var m Module
		m.Statuses = []string{"queued", "complete", "returned"}
		m.Actions = []string{"find", "changeStatus"}
		if err := json.Unmarshal([]byte(raw), &m.WorkflowPolicy); err != nil {
			return false
		}
		if amend != nil {
			amend(&m)
		}
		return m.ValidateWorkflow() == nil
	}
	for _, n := range []string{"1", "60", "1440"} {
		if !valid(n, nil) {
			t.Fatalf("qualified review unavailable for %s minutes", n)
		}
	}
	for _, n := range []string{"0", "-1", "1.5", "null", "true", `"4"`, "1441"} {
		if valid(n, nil) {
			t.Fatalf("accepted invalid review claim interval %s", n)
		}
	}
	for _, amend := range []func(*Module){
		func(m *Module) { m.Actions = []string{"changeStatus"} },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Parallel = true },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Reviewers = nil },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Permission = "workflow:assign" },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Reviewers[0].Permission = "workflow:assign" },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Reviewers[0].Permission = "workflow:human" },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Reviewers[0].Permission = "role:update" },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Role = "read" },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Role = "update" },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Role = "changeStatus" },
		func(m *Module) { m.WorkflowPolicy.Guards[0].Permission = "user:delegate" },
	} {
		if valid("30", amend) {
			t.Fatal("accepted a conflicting review policy")
		}
	}
}

func TestReviewDelegationLimits(t *testing.T) {
	valid := func(options string) bool {
		var m Module
		m.Statuses = []string{"queued", "complete", "returned"}
		m.Actions = []string{"find", "changeStatus"}
		raw := `{"version":1,"guards":[{"from":"queued","to":"complete","reviewers":[{"permission":"review:legal","count":1}],` + options + `}]}`
		return json.Unmarshal([]byte(raw), &m.WorkflowPolicy) == nil && m.ValidateWorkflow() == nil
	}
	if !valid(`"claimMinutes":5,"delegateMinutes":5`) {
		t.Fatal("delegation should allow a duration equal to the assignment window")
	}
	for _, interval := range []string{"0", "-1", "1.5", "null", "true", `"1"`, "6"} {
		if valid(`"claimMinutes":5,"delegateMinutes":` + interval) {
			t.Fatalf("invalid delegation duration accepted %s", interval)
		}
	}
	if valid(`"delegateMinutes":1`) {
		t.Fatal("delegation requires assigned approvals")
	}
}
