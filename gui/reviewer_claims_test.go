package gui

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSeparateIssuerReviewerGrants(t *testing.T) {
	var d design
	if err := json.Unmarshal([]byte(`{"name":"billing","runtime":"go","database":"sqlite","iam":"standalone","modules":[{"name":"invoice"}]}`), &d); err != nil {
		t.Fatal(err)
	}
	guard := `{"workflowPolicy":{"version":1,"guards":[{"from":"ready","to":"done","claimMinutes":30,"reviewers":[{"permission":"review:legal","count":1}]`
	for _, runtime := range []string{"go", "node"} {
		d.Runtime = runtime
		d.Modules[0].Behavior = json.RawMessage(guard + `,"role":"finance"}]}}`)
		if _, err := d.services(); err == nil || !strings.Contains(err.Error(), "review permission") {
			t.Fatal("role attestations must not transfer to a separate IAM registry")
		}
		d.Modules[0].Behavior = json.RawMessage(guard + `,"permission":"review:finance"}]}}`)
		if _, err := d.services(); err != nil {
			t.Fatal(err)
		}
	}
}
