package scaffold

import (
	"encoding/json"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestOptionsPreserveClosedEndpoints(t *testing.T) {
	var s schema.Spec
	if err := applyModuleOptions(&s, `{"actions":[],"bulk":false}`); err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	var saved schema.Spec
	if err := json.Unmarshal(data, &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Actions == nil || len(saved.Actions) != 0 || saved.Bulk == nil || *saved.Bulk {
		t.Fatal("disabled actions were lost on spec round trip")
	}
	for _, raw := range []string{`{"actions":[]}`, `{"actions":[],"bulk":true}`, `{"actions":null,"bulk":false}`, `{"actions":[],"bulk":null}`, `{"bulk":null}`, `{"bulk":"false"}`} {
		if err := applyModuleOptions(&schema.Spec{}, raw); err == nil {
			t.Errorf("accepted %s", raw)
		}
	}
	var normal schema.Spec
	if err := applyModuleOptions(&normal, `{}`); err != nil || normal.Actions != nil || normal.Bulk != nil {
		t.Fatal("ordinary defaults changed")
	}
}
