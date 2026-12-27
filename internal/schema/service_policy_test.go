package schema

import (
	"encoding/json"
	"testing"
)

func reviewedCase() Module {
	m := Module{Key: "case", ID: "caseId", Path: "/api/v1/cases"}
	m.Files, m.AuditTrail = true, true
	m.Fields = map[string]Field{"title": {Type: "string"}, "proof": {Type: "document"}}
	m.Statuses = []string{"draft", "submitted", "approved", "issued", "revoked"}
	m.InitialStatus = "draft"
	m.Transitions = map[string][]string{"draft": {"submitted"}, "submitted": {"approved"}, "approved": {"issued"}, "issued": {"revoked"}}
	m.CustomActions = map[string]Action{
		"issue":  {Target: "record", Path: "issue", Method: "PATCH", From: Strings{"approved"}, To: Strings{"issued"}},
		"submit": {Target: "record", Path: "submit", Method: "PATCH", From: Strings{"draft"}, To: Strings{"submitted"}, ReplaySeconds: 600},
	}
	m.Routes = []Route{
		{Action: "list", Method: "GET", Path: m.Path, Permission: "case:read"},
		{Action: "find", Method: "GET", Path: m.Path + "/{caseId}", Permission: "case:read"},
		{Action: "auditHistory", Method: "GET", Path: m.Path + "/{caseId}/audit", Permission: "case:audit"},
		{Action: "submit", Method: "PATCH", Path: m.Path + "/{caseId}/submit", Permission: "case:submit"},
		{Action: "issue", Method: "PATCH", Path: m.Path + "/{caseId}/issue", Permission: "case:issue"},
		{Action: "create", Method: "POST", Path: m.Path, Permission: "case:create"},
	}
	m.WorkflowPolicy = &WorkflowPolicy{Version: 1, Guards: []WorkflowGuard{
		{From: "submitted", To: "approved", Independent: true},
		{From: "approved", To: "issued", Independent: true},
	}}
	m.Release = &FileRelease{Version: 1, Field: "proof", Approval: "approved", Granted: "issued", Minutes: 30,
		Document:   &DocumentPolicy{Formats: []string{"pdf"}, MaxKiB: 8192, Scan: true, Signature: true},
		Delegation: &DelegationCheck{Version: 1, Provider: "authority", Module: "mandate", Collection: "mandates", Purpose: "review", TimeoutMS: 1000}}
	m.Portal = &Portal{Version: 1, Title: "Cases", Columns: []string{"title"}, Commands: []string{"submit"}, Timeline: true}
	return m
}

func TestBoundReleaseContract(t *testing.T) {
	m := RequireDocumentPolicy(RequireDelegation(reviewedCase()))
	if m.RequiredDelegation("submit") != nil || m.RequiredDelegation("issue") != m.Release.Delegation {
		t.Fatal("wrong operation")
	}
	for name, edit := range map[string]func(*Module){
		"missing audit":      func(m *Module) { m.AuditTrail = false },
		"invalid size":       func(m *Module) { m.Release.Document.MaxKiB++ },
		"ambiguous provider": func(m *Module) { m.Release.Delegation.Provider = "other/owner" },
		"unsupported route":  func(m *Module) { m.Routes[4].Bulk = true },
		"missing operation":  func(m *Module) { delete(m.CustomActions, "issue") },
		"generic route":      func(m *Module) { m.Actions = []string{"changeStatus"} },
		"other file":         func(m *Module) { m.Fields["extra"] = Field{Type: "image"} },
		"unprotected":        func(m *Module) { m.WorkflowPolicy.Guards[0].Independent = false },
		"unreachable":        func(m *Module) { delete(m.Transitions, "submitted") },
		"approval bypass":    func(m *Module) { m.Transitions["draft"] = []string{"issued"} },
	} {
		t.Run(name, func(t *testing.T) {
			m := reviewedCase()
			edit(&m)
			if m.ValidateRelease() == nil {
				t.Fatal("invalid release accepted")
			}
		})
	}
}

func TestBoundPortalContract(t *testing.T) {
	m := RequireTimeline(reviewedCase())
	if !m.UsesCommandReceipts() || m.ReplayWindow("submit") != 600 || m.ReplayWindow("issue") != 0 || m.ReplayWindow("unknown") != 0 {
		t.Fatal("command scope")
	}
	m.IdempotencySeconds = 300
	if m.ReplayWindow("update") != 300 || m.ReplayWindow("submit") != 600 {
		t.Fatal("module fallback")
	}
	for name, edit := range map[string]func(*Module){
		"control in title":      func(m *Module) { m.Portal.Title = "Cases\nDrafts" },
		"nested":                func(m *Module) { m.Path = "/accounts/{id}/cases" },
		"unscoped audit":        func(m *Module) { m.Routes[2].Permission = "" },
		"missing find":          func(m *Module) { m.Routes[1].Bulk = true },
		"changed command route": func(m *Module) { m.Routes[3].Path += "/other" },
		"duplicate command":     func(m *Module) { m.Portal.Commands = []string{"submit", "submit"} },
		"protected column":      func(m *Module) { m.Fields["title"] = Field{Type: "string", ReadPermission: "case:private"} },
		"duplicate column":      func(m *Module) { m.Portal.Columns = []string{"title", "title"} },
	} {
		t.Run(name, func(t *testing.T) {
			m := reviewedCase()
			edit(&m)
			if m.ValidatePortal() == nil {
				t.Fatal("invalid portal accepted")
			}
		})
	}
}

func TestHTTPChecksUseOnlyOwnedOperations(t *testing.T) {
	for _, input := range []string{"[]", "null", `[{"url":"example"}]`} {
		var r ScenarioRequests
		if json.Unmarshal([]byte(input), &r) == nil {
			t.Fatal("invalid request definition")
		}
	}
	var r ScenarioRequests
	if err := json.Unmarshal([]byte(`[{"actor":"creator","command":"submit","status":"submitted","code":200}]`), &r); err != nil {
		t.Fatal(err)
	}
	m := reviewedCase()
	scenario := RuleScenario{ID: "submitCase", Requests: r}
	m.Scenarios = []RuleScenario{scenario}
	if !m.HasHTTPScenarios() || m.checkRequests(scenario) != nil {
		t.Fatal("expected valid command")
	}
	for _, key := range []string{"unknown", "issue"} {
		scenario.Requests[0].Command = key
		if m.checkRequests(scenario) == nil {
			t.Fatal("accepted unsupported command", key)
		}
	}
	scenario.Requests[0].Command = "submit"
	m.Fields["amount"] = Field{Type: "decimal", Computed: &Formula{}}
	scenario.Facts = map[string]any{"amount": "1"}
	if m.checkRequests(scenario) == nil {
		t.Fatal("accepted a generated value")
	}
	scenario.Facts = nil
	m.Routes[5].Bulk = true
	if m.checkRequests(scenario) == nil {
		t.Fatal("used a bulk create")
	}
}

func TestRequiredPolicyRegistration(t *testing.T) {
	for name, register := range map[string]func(Module) Module{"portal": RequirePortal, "history": RequireTimeline, "release": RequireRelease, "document": RequireDocumentPolicy, "delegation": RequireDelegation} {
		t.Run(name, func(t *testing.T) {
			defer func() {
				if recover() == nil {
					t.Fatal("missing definition ignored")
				}
			}()
			register(Module{})
		})
	}
}

func TestPortalDashboardOptions(t *testing.T) {
	m := reviewedCase()
	m.Portal = &Portal{Version: 1, Title: "Cases", Columns: []string{"title"}, Application: "Review", Dashboard: true, Administration: true}
	RequirePortalOptions(m)
	m.Portal.Application = "Internal\nname"
	if m.ValidatePortal() == nil {
		t.Fatal("multiline title")
	}
	m.Portal.Application = "Review"
	m.Portal.Columns = []string{"proof"}
	if m.ValidatePortal() == nil {
		t.Fatal("document exposed in register")
	}
}
