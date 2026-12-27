package schema

import (
	"encoding/json"
	"testing"
	"time"
)

func TestWorkflowExtension(t *testing.T) {
	parse := func(option string) (Module, error) {
		var m Module
		m.Statuses = []string{"waiting", "settled"}
		m.Actions = []string{"find", "changeStatus"}
		m.Transitions = map[string][]string{"waiting": {"settled"}, "settled": {}}
		raw := `{"version":2,"calendar":{"weekdays":[1,2,3,4,5],"holidays":["2026-12-21"]},"guards":[{"from":"waiting","to":"settled",` + option + `}]}`
		if err := json.Unmarshal([]byte(raw), &m.WorkflowPolicy); err != nil {
			return m, err
		}
		return m, m.ValidateWorkflow()
	}
	const late = `"withinMinutes":30,"escalation":"claims:escalate"`
	opt := late + `,"escalationMinutes":`
	m, err := parse(opt + "60")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(m.WorkflowPolicy)
	var decoded map[string]any
	_ = json.Unmarshal(raw, &decoded)
	if decoded["guards"].([]any)[0].(map[string]any)["escalationMinutes"] != float64(60) {
		t.Fatal("lost the extension in the compiled policy")
	}
	start := time.Date(2026, 12, 18, 23, 30, 0, 0, time.UTC)
	if m.WorkflowPolicy.Calendar.Deadline(start, 90).Format(time.RFC3339) != "2026-12-22T01:00:00Z" {
		t.Fatal("the work clock ran on a weekend or holiday")
	}
	for _, option := range []string{opt + "10081", opt + "0", opt + "null", opt + "-1", opt + "1.5", opt + `"4"`,
		`"withinMinutes":2,"escalationMinutes":2`, `"escalation":"claims:late","escalationMinutes":2`,
		`"withinMinutes":2,"escalation":"role:owner","escalationMinutes":3`,
		`"withinMinutes":527040,"escalation":"claims:escalate","escalationMinutes":1`} {
		if _, err := parse(option); err == nil {
			t.Errorf("accepted invalid extension %s", option)
		}
	}
	if _, err := parse(late); err != nil {
		t.Fatal("legacy late access requires no extension")
	}
}
