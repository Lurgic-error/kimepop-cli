package scaffold

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestNewModulePluralDefaults(t *testing.T) {
	startProject(t)
	run(t, true, "m", "crmFeedback", "-f", "message:text!")
	const parent = "internal/modules/crmFeedback/"
	const child = parent + "equipment/"
	run(t, true, "add-sub-module", "crmFeedback", "equipment", "--dry-run")
	if _, err := os.Stat(child); !os.IsNotExist(err) {
		t.Fatal("dry run wrote a submodule")
	}
	run(t, true, "add-sub-module", "crmFeedback", "equipment", "-f", "label:string!")
	check := func() {
		t.Helper()
		var routes []struct{ Module, Method, Path string }
		if err := json.Unmarshal([]byte(run(t, true, "routes")), &routes); err != nil {
			t.Fatal(err)
		}
		for _, tc := range []struct{ dir, key, leaf, path string }{
			{parent, "crmFeedback", "crmFeedback", "/api/v1/crm-feedback-entries"},
			{child, "crmFeedback/equipment", "equipment", "/api/v1/crm-feedback-entries/equipment-entries"},
		} {
			var spec schema.Spec
			if err := loadJSON(tc.dir+tc.leaf+".spec.json", &spec); err != nil {
				t.Fatal(err)
			}
			if spec.Name != tc.leaf || spec.Singular != "" || spec.Plural != tc.leaf+"Entries" {
				t.Fatalf("%s got name %q, singular %q, plural %q", tc.key, spec.Name, spec.Singular, spec.Plural)
			}
			if tc.dir == child {
				if ref := spec.Fields["crmFeedback"]; !ref.Parent || ref.To != "crmFeedback" {
					t.Fatal("parent reference changed with the collection name")
				}
			}
			for _, endpoint := range []string{tc.path, tc.path + "/{" + tc.leaf + "Id}"} {
				found := false
				for _, r := range routes {
					if r.Module == tc.key && r.Method == "GET" && r.Path == endpoint {
						found = true
					}
				}
				if !found {
					t.Errorf("missing GET %s for %s", endpoint, tc.key)
				}
				property(t, document(t), "paths", endpoint, "get")
			}
		}
	}
	check()
	hooks := read(t, parent+"hooks.go") + "\n// Handwritten feedback policy.\n"
	write(t, parent+"hooks.go", hooks)
	run(t, true, "generate")
	check()
	if read(t, parent+"hooks.go") != hooks {
		t.Fatal("regeneration modified authored hooks")
	}
}

func TestModulePluralOverrides(t *testing.T) {
	startProject(t)
	run(t, true, "add-module", "staff", "--plural", "teamMembers")
	const staff = "internal/modules/staff/staff.spec.json"
	original := read(t, staff)
	mustContain(t, original, `"plural": "teamMembers"`)
	run(t, true, "m", "staff", "--force")
	if read(t, staff) != original {
		t.Fatal("forced regeneration changed the stored override")
	}
	run(t, true, "m", "series", "--singular", "episode")
	run(t, true, "m", "news", "--singular", "article", "--plural", "news")
	run(t, true, "generate")
	mustContain(t, read(t, "internal/modules/news/article.spec.json"), `"singular": "article"`, `"plural": "news"`)
	mustContain(t, run(t, true, "routes"), "/api/v1/team-members/{staffId}", "/api/v1/episodes/{episodeId}", "/api/v1/news/{articleId}")
	if property(t, document(t), "paths", "/api/v1/news", "get")["operationId"] != "listNews" {
		t.Fatal("regeneration dropped an explicit plural matching the module name")
	}
	before := read(t, tracked)
	for _, args := range [][]string{
		{"m", "fish", "--plural", "fish"},
		{"m", "fish", "--singular", "fish"},
		{"m", "fish", "--plural="},
		{"m", "fish", "--singular="},
		{"add-sub-module", "staff", "fish", "--plural", "Fish"},
	} {
		mustContain(t, refused(t, args...), "singular and plural are both Fish")
	}
	for _, dir := range []string{"internal/modules/fish", "internal/modules/staff/fish"} {
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Errorf("rejected override left %s", dir)
		}
	}
	if read(t, tracked) != before {
		t.Fatal("rejected override modified project state")
	}
	const ambiguous = `{"name":"staff","fields":{}}`
	write(t, staff, ambiguous)
	mustContain(t, refused(t, "generate"), "singular and plural are both Staff")
	mustContain(t, refused(t, "add-module", "staff", "--force"), "singular and plural are both Staff")
	if read(t, staff) != ambiguous {
		t.Fatal("automatic names must never repair an existing declaration")
	}
}

func TestModulePluralRouteConflict(t *testing.T) {
	startProject(t)
	run(t, true, "m", "crmFeedbackEntry")
	run(t, true, "m", "order")
	run(t, true, "add-sub-module", "order", "equipmentEntry")
	api, state := read(t, openAPIPath), read(t, tracked)
	mustContain(t, refused(t, "add-module", "crmFeedback"), "conflicting module path /api/v1/crm-feedback-entries")
	mustContain(t, refused(t, "add-sub-module", "order", "equipment"), "conflicting module path /api/v1/orders/equipment-entries")
	for _, dir := range []string{"internal/modules/crmFeedback", "internal/modules/order/equipment"} {
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Errorf("conflicting declaration left %s", dir)
		}
	}
	if read(t, openAPIPath) != api || read(t, tracked) != state {
		t.Fatal("conflicting route modified existing project files")
	}
}
