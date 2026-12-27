package gui

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSeparateIssuerExpiry(t *testing.T) {
	var d design
	if err := json.Unmarshal([]byte(`{"name":"billing","runtime":"go","database":"sqlite","iam":"standalone","modules":[{"name":"coupon"}]}`), &d); err != nil {
		t.Fatal(err)
	}
	for _, runtime := range []string{"go", "node"} {
		d.Runtime = runtime
		d.IAM = "standalone"
		d.Modules[0].Service = ""
		d.Modules[0].Behavior = json.RawMessage(`{"schedule":{"minutes":15}}`)
		if _, err := d.services(); err != nil {
			t.Fatal("ordinary scan", err)
		}
		d.Modules[0].Behavior = json.RawMessage(`{"schedule":{"minutes":15,"expireFrom":"open"}}`)
		if _, err := d.services(); err == nil || !strings.Contains(err.Error(), "expiry") {
			t.Fatal("linked issuer cannot issue expiry credentials")
		}
		d.IAM = "embedded"
		if _, err := d.services(); err != nil {
			t.Fatal("primary dedicated JWT profile", err)
		}
		d.Modules[0].Service = "consumer"
		if _, err := d.services(); err == nil || !strings.Contains(err.Error(), "expiry") {
			t.Fatal("separate consumer cannot issue expiry credentials")
		}
	}
}
