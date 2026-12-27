package gui

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestDesignerPluralCommands(t *testing.T) {
	for _, runtime := range []string{"go", "node"} {
		t.Run(runtime, func(t *testing.T) {
			other := map[string]string{"go": "node", "node": "go"}[runtime]
			doc := fmt.Sprintf(`{
				"name":"shop","runtime":%q,"database":"sqlite","iam":"embedded",
				"modules":[
					{"name":"crmFeedback","fields":"note:text!"},
					{"name":"crmFeedback/fish"},
					{"name":"staff","plural":"staffMembers"},
					{"name":"people"},
					{"name":"ticket","plural":"supportCases"},
					{"name":"category","service":"catalog"},
					{"name":"category/customerFeedback","service":"catalog"},
					{"name":"category/equipment","service":"catalog","plural":"assets"},
					{"name":"news","service":"catalog"}
				],
				"serviceProfiles":[{"name":"catalog","runtime":%q,"database":"postgres"}]
			}`, runtime, other)
			var d design
			if err := json.Unmarshal([]byte(doc), &d); err != nil || !d.valid() {
				t.Fatalf("rejected design: %v", err)
			}
			groups, err := d.services()
			if err != nil || len(groups) != 2 || groups[0].Runtime != runtime || groups[1].Runtime != other {
				t.Fatalf("invalid service placement: %v", err)
			}
			want := [][][]string{
				{
					{"add-module", "crmFeedback", "--plural", "crmFeedbackEntries", "--fields", "note:text!"},
					{"add-sub-module", "crmFeedback", "fish", "--plural", "fishEntries"},
					{"add-module", "staff", "--plural", "staffMembers"},
					{"add-module", "people"},
					{"add-module", "ticket", "--plural", "supportCases"},
					{"add-iam"},
				},
				{
					{"add-module", "category"},
					{"add-sub-module", "category", "customerFeedback", "--plural", "customerFeedbackEntries"},
					{"add-sub-module", "category", "equipment", "--plural", "assets"},
					{"add-module", "news", "--plural", "newsEntries"},
				},
			}
			for i, service := range groups {
				got := service.commands()[1:]
				if !slices.EqualFunc(got, want[i], slices.Equal[[]string]) {
					t.Errorf("%s got %q, want %q", service.Name, got, want[i])
				}
			}
		})
	}
}

func TestDesignerPluralValidation(t *testing.T) {
	const host = "127.0.0.1:4317"
	editor := handler(host)
	for _, item := range []struct{ name, plural string }{
		{"fish", `""`}, {"fish", "null"}, {"fish", "0"}, {"fish", "true"}, {"fish", "[]"},
		{"fish", `" fishEntries"`}, {"fish", `"fish-entries"`}, {"fish", `"1fish"`},
		{"fish", `"fish/other"`}, {"fish", `"--files"`}, {"fish", `"físh"`},
		{"fish", `"` + strings.Repeat("a", 71) + `"`},
		{"fish", `"FISH"`}, {"crmFeedback", `"CRMFeedback"`}, {"people", `"Person"`},
		{"orders/categories", `"category"`}, {"customer", `"Customer"`},
	} {
		body := fmt.Sprintf(`{"name":"shop","runtime":"go","database":"sqlite","modules":[{"name":%q,"plural":%s}]}`, item.name, item.plural)
		var d design
		if json.Unmarshal([]byte(body), &d) == nil && d.valid() {
			t.Errorf("accepted %s with plural %s", item.name, item.plural)
			continue
		}
		req := httptest.NewRequest(http.MethodPost, "http://"+host+"/generate", strings.NewReader(body))
		req.Header.Set("Origin", "http://"+host)
		req.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		editor.ServeHTTP(res, req)
		if res.Code != http.StatusBadRequest {
			t.Errorf("invalid plural for %s returned HTTP %d", item.name, res.Code)
		}
	}
}

func TestDesignerPluralLength(t *testing.T) {
	leaf := strings.Repeat("a", 55) + "Feedback"
	for _, provided := range []string{"", `,"plural":"` + leaf + `Entries"`} {
		body := fmt.Sprintf(`{"name":"shop","runtime":"node","database":"sqlite","modules":[{"name":%q%s}]}`, leaf, provided)
		var d design
		if err := json.Unmarshal([]byte(body), &d); err != nil || !d.valid() {
			t.Fatalf("rejected maximum length: %v", err)
		}
		if got := d.commands()[1]; !slices.Equal(got, []string{"add-module", leaf, "--plural", leaf + "Entries"}) {
			t.Fatalf("wrong maximum length command: %q", got)
		}
	}
}

func TestDesignerPluralIAM(t *testing.T) {
	for _, mode := range []string{"none", "embedded", "standalone"} {
		for _, service := range []string{"", "catalog"} {
			for _, plural := range []string{"users", "User", "roles", "Role", "SESSION", "Sessions", "auth", "iam", "admins", "Admin", "teamUsers", "authors"} {
				body := fmt.Sprintf(`{"name":"shop","runtime":"node","database":"sqlite","iam":%q,"modules":[{"name":"team","plural":%q,"service":%q}]}`, mode, plural, service)
				var d design
				ok := json.Unmarshal([]byte(body), &d) == nil && d.valid()
				if want := mode == "none" || plural == "teamUsers" || plural == "authors"; ok != want {
					t.Errorf("IAM %s, service %q, plural %q: got %t, want %t", mode, service, plural, ok, want)
				}
			}
		}
	}
}

func TestDesignerPluralRoutes(t *testing.T) {
	for _, tc := range []struct {
		modules string
		valid   bool
	}{
		{`{"name":"crmFeedback"},{"name":"crmFeedbackEntry"}`, false},
		{`{"name":"crmFeedbackEntry"},{"name":"crmFeedback","plural":"crmFeedbackEntries"}`, false},
		{`{"name":"order"},{"name":"order/fish"},{"name":"order/fishEntry"}`, false},
		{`{"name":"order"},{"name":"order/fish"},{"name":"fishEntry"}`, true},
		{`{"name":"order"},{"name":"order/fish"},{"name":"pool"},{"name":"pool/fishEntry"}`, true},
		{`{"name":"fish"},{"name":"fishEntry","service":"market"}`, true},
		{`{"name":"fish","behavior":{"basePath":"pond"}},{"name":"fishEntry"}`, true},
		{`{"name":"fish"},{"name":"legacy","behavior":{"basePath":"fish-entries"}}`, false},
		{`{"name":"task","plural":"activities"},{"name":"activity"}`, false},
		{`{"name":"task","plural":"workItems"},{"name":"activity","plural":"WorkItems"}`, false},
	} {
		for _, runtime := range []string{"go", "node"} {
			var d design
			body := fmt.Sprintf(`{"name":"shop","runtime":%q,"database":"sqlite","modules":[%s]}`, runtime, tc.modules)
			if err := json.Unmarshal([]byte(body), &d); err != nil {
				t.Fatal(err)
			}
			if got := d.valid(); got != tc.valid {
				t.Errorf("%s got %t, want %t for %s", runtime, got, tc.valid, tc.modules)
			}
		}
	}
}
