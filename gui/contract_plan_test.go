package gui

import (
	"encoding/json"
	"os"
	"testing"
)

func TestContractPlanRequiresRealFieldsAndRoutes(t *testing.T) {
	var doc architectureDocument
	raw, err := os.ReadFile("../tests/fixtures/service-links.json")
	if err != nil || json.Unmarshal(raw, &doc) != nil {
		t.Fatal("invalid links fixture")
	}
	var draft design
	if err := json.Unmarshal([]byte(`{"name":"orders","runtime":"go","database":"sqlite","modules":[{"name":"order","fields":"code:string!,count:integer"},{"name":"invoice","fields":"reference:string!,quantity:integer","service":"invoicing"}]}`), &draft); err != nil {
		t.Fatal(err)
	}
	valid := func() error { return draft.validateDeliveries(doc) }
	if err := valid(); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"permission", "path", "trigger"} {
		old := doc.Integrations[0][k]
		doc.Integrations[0][k] = map[string]string{"permission": "invoice:read", "path": "/api/v1/customers", "trigger": "changeStatus"}[k]
		if valid() == nil {
			t.Error("expected to reject", k)
		}
		doc.Integrations[0][k] = old
	}
	target := &draft.Modules[1]
	target.Behavior = json.RawMessage(`{"recordScope":"assigned"}`)
	if valid() == nil {
		t.Fatal("machine delivery to a human-only workflow accepted")
	}
	target.Behavior = nil
	for _, raw := range []string{"reference:number!,quantity:integer", "reference:string[],quantity:integer", "reference:string!,quantity:integer,lost:string!"} {
		target.Fields = raw
		if valid() == nil {
			t.Error("expected to reject", raw)
		}
	}
	target.Fields = "reference:string!,quantity:integer"
	target.Behavior = json.RawMessage(`{"actions":["list"]}`)
	if valid() == nil {
		t.Error("expected disabled create to fail")
	}
}

func TestDelegationRegisterBinding(t *testing.T) {
	var d design
	if err := json.Unmarshal([]byte(`{"name":"cases","runtime":"go","modules":[{"name":"claim","fields":"reference:string!","behavior":{"release":{"delegation":{"provider":"access","module":"mandate","collection":"mandates"}}}},{"name":"mandate","service":"access","statuses":"active,revoked","fields":"delegate:string!,resource:string!,operation:string!,purpose:string!,tenant:string!,validFrom:string!,validUntil:string!"}]}`), &d); err != nil {
		t.Fatal(err)
	}
	valid := func() error { return d.validateDeliveries(architectureDocument{}) }
	if err := valid(); err != nil {
		t.Fatal(err)
	}
	m := &d.Modules[1]
	m.Service = "cases"
	if valid() == nil {
		t.Error("wrong owner accepted")
	}
	m.Service = "access"
	m.Behavior = json.RawMessage(`{"recordScope":"assigned"}`)
	if valid() == nil {
		t.Error("delegation register with human-only access accepted")
	}
	m.Behavior = json.RawMessage(`{"actions":["list"]}`)
	if valid() == nil {
		t.Error("missing read endpoint accepted")
	}
	m.Behavior = nil
	m.Fields = "delegate:string!"
	if valid() == nil {
		t.Error("missing scope accepted")
	}
}

func TestContractPlanUsesEntityPermissionForPluralTargets(t *testing.T) {
	var doc architectureDocument
	raw, err := os.ReadFile("../tests/fixtures/service-links.json")
	if err != nil || json.Unmarshal(raw, &doc) != nil {
		t.Fatal("invalid links fixture")
	}
	var draft design
	if err := json.Unmarshal([]byte(`{"name":"orders","runtime":"go","database":"sqlite","modules":[{"name":"order","fields":"code:string!,count:integer"},{"name":"invoices","fields":"reference:string!,quantity:integer","service":"invoicing"}]}`), &draft); err != nil {
		t.Fatal(err)
	}
	target, link := &draft.Modules[1], doc.Integrations[0]
	for _, runtime := range []string{"go", "node"} {
		draft.Runtime = runtime
		for _, item := range []struct{ name, entity, route string }{
			{"invoices", "invoice", "invoices"},
			{"categories", "category", "categories"},
			{"serviceTickets", "serviceTicket", "service-tickets"},
			{"people", "person", "people"},
			{"equipment", "equipment", "equipment-entries"},
		} {
			target.Name, target.Behavior = item.name, nil
			link["targetModule"], link["path"], link["permission"] = item.name, "/api/v1/"+item.route, item.entity+":create"
			if err := draft.validateDeliveries(doc); err != nil {
				t.Errorf("%s %s rejected its generated permission: %v", runtime, item.name, err)
			}
			link["permission"] = item.name + ":create"
			if item.name != item.entity && draft.validateDeliveries(doc) == nil {
				t.Errorf("%s %s accepted the unnormalized permission", runtime, item.name)
			}
			target.Behavior = json.RawMessage(`{"permissions":{"create":"billing:create"}}`)
			if draft.validateDeliveries(doc) == nil {
				t.Errorf("%s %s ignored a configured grant", runtime, item.name)
			}
			link["permission"] = "billing:create"
			if err := draft.validateDeliveries(doc); err != nil {
				t.Errorf("%s %s rejected an explicit grant: %v", runtime, item.name, err)
			}
		}
	}
}

func TestDeliveryRequiresOwnedStatusEdge(t *testing.T) {
	raw, err := os.ReadFile("../tests/fixtures/service-links.json")
	var doc architectureDocument
	if err != nil || json.Unmarshal(raw, &doc) != nil {
		t.Fatal("fixture")
	}
	var d design
	if err = json.Unmarshal([]byte(`{"name":"orders","runtime":"go","database":"sqlite","modules":[{"name":"order","fields":"code:string!,count:integer","statuses":"open,held","behavior":{"transitions":{"open":["held"],"held":[]}}},{"name":"invoice","fields":"reference:string!,quantity:integer","service":"invoicing"}]}`), &d); err != nil {
		t.Fatal(err)
	}
	l := doc.Integrations[0]
	l["trigger"] = "changeStatus"
	l["transition"] = []string{"open", "held"}
	if err = d.validateDeliveries(doc); err != nil {
		t.Fatal(err)
	}
	for _, edge := range [][]string{{}, {"open"}, {"held", "open"}, {"open", "closed"}, {"open", "held", "closed"}} {
		l["transition"] = edge
		if d.validateDeliveries(doc) == nil {
			t.Fatalf("accepted %v", edge)
		}
	}
	l["trigger"] = "create"
	l["transition"] = []string{"open", "held"}
	if d.validateDeliveries(doc) == nil {
		t.Fatal("accepted a create operation scoped to a transition")
	}
}

func TestNestedDeliveryPlan(t *testing.T) {
	raw, err := os.ReadFile("../tests/fixtures/service-links.json")
	var doc architectureDocument
	if err != nil || json.Unmarshal(raw, &doc) != nil {
		t.Fatal("fixture")
	}
	var d design
	if err = json.Unmarshal([]byte(`{"name":"orders","runtime":"go","database":"sqlite","modules":[{"name":"order","fields":"code:string!,count:integer,invoiceKey:string!"},{"name":"invoice","fields":"reference:string!","behavior":{"basePath":"ledger"},"service":"invoicing"},{"name":"invoice/entry","fields":"reference:string!,quantity:integer","service":"invoicing"}]}`), &d); err != nil {
		t.Fatal(err)
	}
	l := doc.Integrations[0]
	l["targetModule"] = "invoice/entry"
	l["path"] = "/api/v1/ledger/entries"
	l["permission"] = "entry:create"
	mapping := map[string]any{"from": "invoiceKey", "to": "invoice", "type": "string", "required": true, "transform": "copy"}
	l["mappings"] = append(l["mappings"].([]any), mapping)
	if err := d.validateDeliveries(doc); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"to", "required", "transform", "path"} {
		settings := mapping
		if name == "path" {
			settings = l
		}
		old := settings[name]
		settings[name] = map[string]any{"to": "order", "required": false, "transform": "trim", "path": "/api/v1/else/entries"}[name]
		if d.validateDeliveries(doc) == nil {
			t.Error("accepted", name)
		}
		settings[name] = old
	}
}
