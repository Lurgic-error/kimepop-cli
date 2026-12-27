package gui

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

func TestIntegrationFilesHostParity(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("Node is required to compare the two generators")
	}
	for _, mode := range []string{"mixed", "ordered", "receipt", "receipt-go-node", "receipt-node-go", "receipt-node-node", "scheduled", "transition", "audited", "oauth", "queue", "sync", "external"} {
		t.Run(mode, func(t *testing.T) {
			services, links := integrationFixture(t)
			if mode != "mixed" {
				services[1]["runtime"] = "go"
			}
			if mode == "external" {
				links[0]["protocol"] = "webhook"
				links[0]["topic"] = ""
				links[0]["externalWebhook"] = true
			}
			if mode == "sync" {
				links[0]["ordered"] = true
				links[0]["synchronize"] = true
			}
			if mode == "queue" {
				links[0]["protocol"] = "queue"
				links[0]["topic"] = "invoice.work"
			}
			if mode == "oauth" {
				links[0]["clientCredentials"] = true
			}
			if mode == "audited" {
				links[0]["auditReceipts"] = true
			}
			if mode == "scheduled" {
				links[0]["deliverAt"] = "12:45"
			}
			if mode == "transition" {
				links[0]["trigger"] = "changeStatus"
				links[0]["transition"] = []string{"failed", "available"}
			}
			if mode == "ordered" {
				links[0]["ordered"] = true
			}
			if strings.HasPrefix(mode, "receipt") {
				if strings.HasPrefix(mode, "receipt-node") {
					services[0]["runtime"] = "node"
				}
				if strings.HasSuffix(mode, "-node") {
					services[1]["runtime"] = "node"
				}
				links[0]["protocol"] = "rest"
				links[0]["topic"] = ""
				links[0]["receiptField"] = "invoiceConfirmation"
			}
			raw, err := json.Marshal(map[string]any{"services": services, "integrations": links})
			if err != nil {
				t.Fatal(err)
			}
			for _, service := range []string{"orders", "invoicing", "other"} {
				emitted, err := integrationFiles(services, links, service)
				if err != nil {
					t.Fatal(err)
				}
				cmd := exec.Command(node, "-e", `
			const {services,integrations}=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
			const output=require("./integrations").integrationFiles(services,integrations,process.argv[1]);
			process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(output).map(([k,v])=>[k,v.toString("base64")]))));
		`, service)
				cmd.Stdin = bytes.NewReader(raw)
				b, err := cmd.Output()
				if err != nil {
					t.Fatal(err)
				}
				var nodeFiles map[string][]byte
				if err := json.Unmarshal(b, &nodeFiles); err != nil {
					t.Fatal(err)
				}
				if len(nodeFiles) != len(emitted) {
					t.Fatal("different generated file sets", service)
				}
				for name, data := range emitted {
					if !strings.HasSuffix(name, ".json") {
						if !bytes.Equal(data, nodeFiles[name]) {
							t.Errorf("different generated artifact %s %s", service, name)
						}
						continue
					}
					var a, b any
					if json.Unmarshal(data, &a) != nil || json.Unmarshal(nodeFiles[name], &b) != nil || !reflect.DeepEqual(a, b) {
						t.Errorf("different generated contract %s %s", service, name)
					}
				}
			}
		})
	}
}

func integrationFixture(t *testing.T) ([]map[string]any, []map[string]any) {
	t.Helper()
	var data struct{ Services, Integrations []map[string]any }
	b, err := os.ReadFile("../tests/fixtures/service-links.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &data); err != nil {
		t.Fatal(err)
	}
	return data.Services, data.Integrations
}

func TestIntegrationFiles(t *testing.T) {
	services, raw := integrationFixture(t)
	for service, checks := range map[string]map[string]string{
		"orders":    {"client.go": "*int64", "client_test.go": "Test", "openapi.json": "/api/v1/invoices", "asyncapi.json": "orders.created", "README.md": "KIMEPOP_LINK_RECORD_INVOICE"},
		"invoicing": {"client.js": "exports", "client.test.cjs": "test", "client.d.ts": "number", "asyncapi.json": "subscribe"},
		"other":     {},
	} {
		out, err := integrationFiles(services, raw, service)
		if err != nil {
			t.Fatal(err)
		}
		if len(checks) == 0 && len(out) > 0 {
			t.Fatalf("unrelated service received %d files", len(out))
		}
		for key, want := range checks {
			if !bytes.Contains(out["integrations/"+key], []byte(want)) {
				t.Errorf("%s %s missing %s", service, key, want)
			}
		}
		if len(checks) > 0 {
			var data struct {
				Version      int
				Service      string
				Integrations []map[string]any
			}
			if err := json.Unmarshal(out["integrations/contracts.json"], &data); err != nil || data.Version != 1 || data.Service != service || len(data.Integrations) != 1 || data.Integrations[0]["id"] != "record-invoice" {
				t.Fatal("incorrect contract", err)
			}
		}
	}
}

func TestIntegrationFilesRejectInvalidBindings(t *testing.T) {
	services, raw := integrationFixture(t)
	for _, change := range []map[string]any{
		{"id": "../bad"}, {"sourceModule": "invoice"}, {"target": "other"}, {"path": "https://example.invalid"},
		{"path": "/api/../auth"}, {"permission": "*"}, {"permission": "role:assign"}, {"method": "DELETE"},
		{"trigger": "alternate"}, {"credentials": "unsafe"}, {"timeoutMs": 0}, {"version": 0}, {"mappings": []any{}},
		{"mappings": []any{map[string]any{"from": "password", "to": "user", "type": "string"}}},
		{"mappings": []any{map[string]any{"from": "count", "to": "count", "type": "integer", "transform": "trim"}}},
		{"mappings": []any{map[string]any{"from": "count", "to": "field", "type": "integer", "other": "unknown"}}},
	} {
		input := map[string]any{}
		for k, v := range raw[0] {
			input[k] = v
		}
		for k, v := range change {
			input[k] = v
		}
		if _, err := integrationFiles(services, []map[string]any{input}, "orders"); err == nil {
			t.Errorf("accepted %v", change)
		}
	}
}

func TestReviewedIntegrationVersionReachesBothGoPackages(t *testing.T) {
	services, links := integrationFixture(t)
	services[1]["runtime"] = "go"
	for _, owner := range []string{"orders", "invoicing"} {
		link := links[0]
		link["version"] = 1
		first, err := integrationFiles(services, links, owner)
		if err != nil {
			t.Fatal(err)
		}
		link["version"] = 2
		updated, err := integrationFiles(services, links, owner)
		if err != nil {
			t.Fatal(err)
		}
		for _, path := range []string{"integrations/client.go", "integrations/client_test.go", "integrations/contracts.json"} {
			if bytes.Equal(first[path], updated[path]) {
				t.Errorf("%s: changing the contract version left %s unchanged", owner, path)
			}
		}
		for _, want := range []string{"record-invoice", "/api/v1/invoices", "uppercase", "Version_record_invoice"} {
			if !strings.Contains(string(updated["integrations/client_test.go"]), want) {
				t.Errorf("%s: missing reviewed binding %q", owner, want)
			}
		}
	}
}

func TestReceiptContract(t *testing.T) {
	services, raw := integrationFixture(t)
	raw[0]["protocol"] = "rest"
	raw[0]["topic"] = ""
	raw[0]["receiptField"] = "invoiceConfirmation"
	services[0]["runtime"] = "node"
	for _, name := range []string{"orders", "invoicing"} {
		files, err := integrationFiles(services, raw, name)
		if err != nil {
			t.Fatal(err)
		}
		ts := string(files["integrations/client.d.ts"])
		if !strings.Contains(ts, "export interface Receipt_record_invoice {") ||
			!strings.Contains(ts, "invoiceConfirmation: string;") ||
			strings.Contains(ts, "Promise<Receipt_record_invoice>") != (name == "orders") {
			t.Fatalf("wrong sender or mapped receipt for %s", name)
		}
	}
	services[0]["runtime"] = "go"
	services[1]["runtime"] = "go"
	for _, name := range []string{"orders", "invoicing"} {
		files, err := integrationFiles(services, raw, name)
		if err != nil {
			t.Fatal(err)
		}
		for _, file := range []string{"integrations/client.go", "integrations/openapi.json", "integrations/contracts.json"} {
			if !bytes.Contains(files[file], []byte("invoiceConfirmation")) {
				t.Fatal(file)
			}
		}
	}
	for _, invalid := range []string{"secret", "bad.name", "token", "status"} {
		raw[0]["receiptField"] = invalid
		if _, err := integrationFiles(services, raw, "orders"); err == nil {
			t.Error(invalid)
		}
	}
}

func TestIntegrationSenderInterfaces(t *testing.T) {
	services, links := integrationFixture(t)
	for _, runtime := range []string{"go", "node"} {
		services[0]["runtime"] = runtime
		out, err := integrationFiles(services, links, "orders")
		if err != nil {
			t.Fatal(err)
		}
		name := "senders.go"
		if runtime == "node" {
			name = "senders.d.ts"
		}
		if !bytes.Contains(out["integrations/"+name], []byte("Sender_record_invoice")) {
			t.Fatalf("missing %s sender interface", runtime)
		}
	}
}

func TestDeliveryAuditPolicy(t *testing.T) {
	services, links := integrationFixture(t)
	for _, v := range []any{false, "true", 0, nil, map[string]any{}} {
		links[0]["auditReceipts"] = v
		if _, err := integrationFiles(services, links, "orders"); err == nil {
			t.Error("invalid delivery receipt policy accepted")
		}
	}
}
