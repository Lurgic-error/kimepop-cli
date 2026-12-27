package scaffold

import (
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"strings"
	"testing"
)

func TestCommandSequences(t *testing.T) {
	const item = `{"command":"ship","actor":"reviewer","code":200,"status":"shipped"}`
	const raw = `{"scenarios":[{"id":"order","at":"2026-01-01T00:00:00Z","rule":"ready","expected":"allow","facts":{},"requests":[` + item + `]}]}`
	check := func(input string) error {
		var spec schema.Spec
		if err := applyModuleOptions(&spec, input); err != nil {
			return err
		}
		spec.WorkflowPolicy = &schema.WorkflowPolicy{Rules: []schema.WorkflowRule{{ID: "ready"}}}
		spec.Statuses = []string{"draft", "shipped"}
		spec.CustomActions = map[string]schema.Action{"ship": {Method: "PATCH", To: schema.Strings{"shipped"}}}
		return (schema.Module{Spec: spec, Routes: []schema.Route{{Action: "create", Method: "POST"}, {Action: "ship", Method: "PATCH"}}}).ValidateWork()
	}
	if err := check(raw); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{
		strings.Replace(raw, "ship\"", "missing\"", 1),
		strings.Replace(raw, "reviewer", "operator", 1),
		strings.Replace(raw, "shipped", "deleted", 1),
		strings.Replace(raw, "200", "500", 1),
		strings.Replace(raw, "["+item+"]", "null", 1),
		strings.Replace(raw, item, strings.Repeat(item+",", 16)+item, 1),
		strings.Replace(raw, item, item+` ,{"url":"https://example.invalid"}`, 1),
	} {
		if err := check(bad); err == nil {
			t.Error("accepted invalid HTTP sequence", bad)
		}
	}
}
