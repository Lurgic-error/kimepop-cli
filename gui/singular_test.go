package gui

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestDesignerSingularCommands(t *testing.T) {
	for _, runtime := range []string{"go", "node"} {
		t.Run(runtime, func(t *testing.T) {
			var d design
			body := fmt.Sprintf(`{"name":"support","runtime":"%s","database":"sqlite","modules":[
    {"name":"crmFeedback","singular":"customerNote","plural":"replies","fields":"topic:string!"},
    {"name":"crmFeedback/equipment","singular":"device","fields":"details:string!"}
   ]}`, runtime)
			if err := json.Unmarshal([]byte(body), &d); err != nil || !d.valid() {
				t.Fatalf("invalid plan %v", err)
			}
			want := [][]string{
				{"add-module", "crmFeedback", "--singular", "customerNote", "--plural", "replies", "--fields", "topic:string!"},
				{"add-sub-module", "crmFeedback", "equipment", "--singular", "device", "--fields", "details:string!"},
			}
			if got := d.commands()[1:]; !slices.EqualFunc(got, want, slices.Equal[[]string]) {
				t.Fatalf("wrong commands %v", got)
			}
			if runtime != "go" {
				return
			}
			tmp := t.TempDir()
			if err := d.createGoService(tmp); err != nil {
				t.Fatal(err)
			}
			for _, item := range []struct{ key, entity, plural string }{
				{"crmFeedback", "customerNote", "replies"},
				{"crmFeedback/equipment", "device", ""},
			} {
				b, err := os.ReadFile(filepath.Join(tmp, "support", "internal/modules", item.key, item.entity+".spec.json"))
				var spec struct {
					Singular, Plural string
					Fields           map[string]struct{ Parent bool }
				}
				if err != nil || json.Unmarshal(b, &spec) != nil || spec.Singular != item.entity || spec.Plural != item.plural ||
					item.entity == "device" && !spec.Fields["customerNote"].Parent {
					t.Errorf("wrong generated definition for %s", item.key)
				}
			}
		})
	}
}

func TestDesignerSingularContract(t *testing.T) {
	var draft design
	const request = `{"name":"orders","runtime":"go","database":"sqlite","modules":[
		{"name":"order","fields":"code:string!,parentKey:string!"},
		{"name":"crmFeedback","singular":"customerNote","plural":"replies","service":"invoicing"},
		{"name":"crmFeedback/equipment","singular":"device","fields":"subject:string!","service":"invoicing"}
	]}`
	if err := json.Unmarshal([]byte(request), &draft); err != nil {
		t.Fatal(err)
	}
	var doc architectureDocument
	raw, err := os.ReadFile("../tests/fixtures/service-links.json")
	if err != nil || json.Unmarshal(raw, &doc) != nil {
		t.Fatal("invalid links fixture")
	}
	link := doc.Integrations[0]
	link["targetModule"] = "crmFeedback/equipment"
	link["path"], link["permission"] = "/api/v1/replies/devices", "device:create"
	parent := map[string]any{"from": "parentKey", "to": "customerNote", "type": "string", "transform": "copy", "required": true}
	link["mappings"] = []any{map[string]any{"from": "code", "to": "subject", "type": "string", "transform": "copy", "required": true}, parent}
	for _, runtime := range []string{"node", "go"} {
		draft.Runtime = runtime
		if err := draft.validateDeliveries(doc); err != nil {
			t.Fatal(runtime, err)
		}
		for field, value := range map[string]string{"permission": "equipment:create", "path": "/api/v1/replies/equipment-entries", "to": "crmFeedback"} {
			obj := link
			if field == "to" {
				obj = parent
			}
			old := obj[field]
			obj[field] = value
			if draft.validateDeliveries(doc) == nil {
				t.Error(runtime, "accepted stale", field)
			}
			obj[field] = old
		}
	}
}

func TestDesignerSingularValidation(t *testing.T) {
	for _, name := range []string{"account", "customerAccessToken", "privateKey", "authorization", "userRole"} {
		body := fmt.Sprintf(`{"name":"support","runtime":"go","database":"sqlite","modules":[{"name":"response","singular":"%s","plural":"replies"}]}`, name)
		var d design
		if json.Unmarshal([]byte(body), &d) == nil && d.valid() {
			t.Errorf("accepted non-public singular %q", name)
		}
	}
	for _, value := range []string{`""`, `null`, `0`, `true`, `[]`, `" plural"`, `"--files"`, `"a/b"`, `"crmFeedback"`, `"constructor"`, `"prototype"`, `"user"`, `"` + strings.Repeat("x", 64) + `"`} {
		body := fmt.Sprintf(`{"name":"support","runtime":"go","database":"sqlite","iam":"embedded","modules":[{"name":"crmFeedback","singular":%s}]}`, value)
		var d design
		if json.Unmarshal([]byte(body), &d) == nil && d.valid() {
			t.Errorf("accepted singular %q", value)
		}
	}
	for _, second := range []string{
		`{"name":"mail","singular":"customerNote","plural":"personalEntries"}`,
		`{"name":"response","singular":"reply"}`,
		`{"name":"customerNote","plural":"entries"}`,
	} {
		body := fmt.Sprintf(`{"name":"support","runtime":"node","database":"sqlite","modules":[{"name":"crmFeedback","singular":"customerNote","plural":"replies"},%s]}`, second)
		var d design
		if json.Unmarshal([]byte(body), &d) == nil && d.valid() {
			t.Errorf("accepted conflicting declaration %s", second)
		}
	}
}
