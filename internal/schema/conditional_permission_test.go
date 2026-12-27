package schema

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestConditionalPermission(t *testing.T) {
	const prefix = `{"version":1,"rules":[{"id":"small","condition":{"field":"units","op":"lte","value":"5"}}],"guards":[{"from":"draft","to":"submitted","permission":"cases:review",`
	build := func(pair string) (Module, error) {
		var m Module
		m.Statuses = []string{"draft", "submitted"}
		m.Actions = []string{"find", "changeStatus"}
		m.Transitions = map[string][]string{"draft": {"submitted"}}
		m.Fields = map[string]Field{"units": {Type: "integer"}}
		err := json.Unmarshal([]byte(prefix+pair+`}]}`), &m.WorkflowPolicy)
		if err != nil {
			return m, err
		}
		return m, m.ValidateWorkflow()
	}
	m, err := build(`"unlessRule":"small","extraPermission":"cases:large"`)
	if err != nil || !m.HasConditionalPermission() || !slices.Equal(m.WorkflowPolicy.ReviewerGrants(), []string{"cases:large"}) {
		t.Fatalf("invalid policy %v", err)
	}
	for _, pair := range []string{
		`"unlessRule":null,"extraPermission":null`, `"unlessRule":"","extraPermission":""`,
		`"unlessRule":"missing","extraPermission":"cases:large"`,
		`"unlessRule":"small","extraPermission":"role:admin"`,
		`"unlessRule":"small","extraPermission":"cases:review"`,
		`"unlessRule":"small","extraPermission":"cases:*"`,
		`"unlessRule":"small"`, `"extraPermission":"cases:large"`,
	} {
		if _, err = build(pair); err == nil {
			t.Error("accepted", pair)
		}
	}
}
