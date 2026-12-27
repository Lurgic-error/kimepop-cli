package gui

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestServiceRuntimeProfiles(t *testing.T) {
	const document = `{"name":"shop","runtime":"node","database":"mysql","iam":"embedded","modules":[{"name":"product"},{"name":"invoice","service":"billing","fields":"receipt:file","files":true}],"serviceProfiles":`
	const profile = `{"name":"billing","runtime":"go","database":"postgres"}`
	var d design
	if err := json.Unmarshal([]byte(document+"["+profile+"]}"), &d); err != nil || !d.valid() {
		t.Fatalf("valid profile not accepted: %v", err)
	}
	groups, err := d.services()
	if err != nil || len(groups) != 2 || groups[0].Runtime != "node" || groups[1].Runtime != "go" || groups[1].Database != "postgres" || groups[1].IAM != "" {
		t.Fatal("wrong group", err)
	}
	if !slices.Contains(groups[1].commands()[1], "--files") {
		t.Fatal("missing Go file support")
	}
	for _, value := range []string{"null", "[null]", "[" + profile + "," + profile + "]", `[{"name":"billing","runtime":"node","database":"mysql"}]`, `[{"name":"BILLING","runtime":"go","database":"postgres"}]`, `[{"name":"billing","runtime":"go","database":"postgres","cli":"x"}]`, `[{"name":"shop","runtime":"go","database":"postgres"}]`, `[{"name":"absent","runtime":"go","database":"postgres"}]`} {
		var invalid design
		if json.Unmarshal([]byte(document+value+"}"), &invalid) == nil && invalid.valid() {
			t.Errorf("invalid service profile accepted: %s", value)
		}
	}
}
