package scaffold

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

const tracked = ".kimepop/state.json"

func TestNodeState(t *testing.T) {
	startProject(t)
	type state struct {
		Version  string `json:"kimepopVersion"`
		Authored map[string]string
	}
	load := func() state {
		var s state
		if err := json.Unmarshal([]byte(read(t, tracked)), &s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	s := load()
	if s.Version != version || s.Authored["main.go"] == "" {
		t.Fatal("missing initial state")
	}
	before := read(t, tracked)
	run(t, true, "m", "asset", "--dry-run")
	if read(t, tracked) != before {
		t.Fatal("preview recorded files")
	}
	write(t, tracked, strings.Replace(before, version, "0.1.0", 1))
	run(t, true, "m", "asset")
	s = load()
	doc := "internal/modules/asset/README.md"
	if s.Version != "0.1.0" || s.Authored[doc] == "" || s.Authored["internal/modules/asset/hooks.go"] == "" {
		t.Fatal("generation lost provenance")
	}
	write(t, doc, strings.ReplaceAll(read(t, doc), "\n", "\r\n"))
	spec := "internal/modules/asset/asset.spec.json"
	write(t, spec, `{"name":"asset","description":"Our equipment","fields":{}}`)
	run(t, true, "generate")
	if !strings.Contains(read(t, doc), "Our equipment") {
		t.Error("untouched guide did not follow spec")
	}
	write(t, doc, "# Local instructions\n")
	write(t, spec, `{"name":"asset","description":"Fleet","fields":{}}`)
	run(t, true, "upgrade", "--allow-dirty")
	if load().Version != version || read(t, doc) != "# Local instructions\n" {
		t.Fatal("authored work overwritten or version lost")
	}
	write(t, tracked, "{bad")
	run(t, false, "generate")
	if read(t, tracked) != "{bad" {
		t.Fatal("corrupt state overwritten")
	}
}

func TestNodeDoctorAuthored(t *testing.T) {
	startProject(t)
	run(t, true, "m", "asset")
	for _, tc := range []struct{ path, body string }{
		{"internal/modules/asset/hooks.go", "package module\n// Authorize Validate Apply"},
		{"internal/modules/asset/hooks_test.go", "package module\n// no tests"},
		{"internal/modules/asset/events.go", "package module\nfunc OnEvent("},
		{"internal/domain/asset/rules.go", "package domain"},
	} {
		original := read(t, tc.path)
		write(t, tc.path, tc.body)
		if err := Run([]string{"doctor"}, &strings.Builder{}); err == nil {
			t.Errorf("doctor accepted incomplete %s", tc.path)
		}
		write(t, tc.path, original)
	}
	if err := os.Remove("internal/modules/asset/README.md"); err != nil {
		t.Fatal(err)
	}
	run(t, false, "doctor")
}

func TestNodeOpenAPI(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam")
	run(t, true, "m", "invoice")
	write(t, "internal/modules/invoice/invoice.spec.json", `{"name":"invoice","fields":{"amount":"number!"},"statuses":["draft","paid"],"transitions":{"draft":["paid"]},"customActions":{"pay":{"to":"paid","event":"PAID"}}}`)
	run(t, true, "generate")
	doc := read(t, "internal/modules/openapi.json")
	var api struct {
		Paths map[string]map[string]struct {
			OperationID string `json:"operationId"`
			Security    []map[string]any
			Responses   map[string]any
		}
	}
	if err := json.Unmarshal([]byte(doc), &api); err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for path, ops := range api.Paths {
		for _, op := range ops {
			if op.OperationID == "" || seen[op.OperationID] {
				t.Errorf("missing or duplicate operation %q", op.OperationID)
				break
			}
			seen[op.OperationID] = true
			if strings.Contains(path, "/auth/") {
				public := strings.HasSuffix(path, "/login") || strings.HasSuffix(path, "/refresh")
				if op.Security == nil || public != (len(op.Security) == 0) {
					t.Errorf("incorrect security %s", path)
				}
			}
		}
	}
	for _, key := range []string{"listInvoices", "findInvoice", "payInvoice", "changeInvoiceStatus", "lookupInvoices", "createInvoices", "deleteInvoice"} {
		if !seen[key] {
			t.Errorf("missing %s", key)
		}
	}
	if api.Paths["/api/v1/auth/login"]["post"].Responses["429"] == nil {
		t.Error("missing throttling response")
	}
	for _, s := range []string{"AuthenticatedUser", "sessionsRevoked", "15 minutes", "Identity and Access - Authentication"} {
		if !strings.Contains(doc, s) {
			t.Errorf("missing auth contract %s", s)
		}
	}
	if !strings.Contains(read(t, "docs/API.md"), "| draft | paid |") {
		t.Error("missing transitions")
	}
}
