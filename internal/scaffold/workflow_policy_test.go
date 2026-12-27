package scaffold

import (
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestWorkflowPolicyModuleOptions(t *testing.T) {
	const valid = `{"workflowPolicy":{"version":1,"rules":[{"id":"eligible","condition":{"field":"units","op":"gt","value":"0"}}],"guards":[{"from":"draft","to":"approved","rule":"eligible","independent":true}]}}`
	check := func(options string) error {
		s := schema.Spec{Name: "claim", Fields: map[string]schema.Field{"units": {Type: "integer"}}, Statuses: []string{"draft", "approved"}}
		if err := applyModuleOptions(&s, options); err != nil {
			return err
		}
		_, err := compile("claim", s, nil)
		return err
	}
	if err := check(valid); err != nil {
		t.Fatal(err)
	}
	for _, bad := range [][2]string{{"units", "metadata"}, {"gt", "eval"}, {"0", "0.1"}, {"approved", "missing"}, {"independent", "arbitrary"}, {`"rule":"eligible"`, `"rule":"missing"`}} {
		if err := check(strings.Replace(valid, bad[0], bad[1], 1)); err == nil {
			t.Errorf("invalid guard accepted %q", bad[1])
		}
	}
}
