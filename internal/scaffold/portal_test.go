package scaffold

import (
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestPortalOptions(t *testing.T) {
	var s schema.Spec
	if err := applyModuleOptions(&s, `{"storage":"relational","portal":{"version":1,"title":"Stock","columns":["name"]}}`); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{`{"storage":"auto"}`, `{"portal":{"title":"Stock","script":"x"}}`} {
		if applyModuleOptions(&s, raw) == nil {
			t.Fatal("accepted unsupported options")
		}
	}
}

func TestRuleScenarioAndSchedule(t *testing.T) {
	var s schema.Spec
	if err := applyModuleOptions(&s, `{"schedule":{"version":1,"first":"2026-01-01T00:00:00Z","minutes":0,"attempts":2},"scenarios":[{"id":"missing","rule":"proof","at":"2026-01-01T00:00:00Z","facts":{},"expected":"deny"}]}`); err != nil {
		t.Fatal(err)
	}
}

func TestPortalCommandOptions(t *testing.T) {
	var s schema.Spec
	if err := applyModuleOptions(&s, `{"portal":{"version":1,"title":"Orders","columns":["reference"],"commands":["submit"]}}`); err != nil {
		t.Fatal(err)
	}
	m := schema.Module{Spec: s, ID: "orderId", Path: "/api/v1/orders", Routes: []schema.Route{
		{Action: "list", Method: "GET", Permission: "read"}, {Action: "find", Method: "GET", Permission: "read"}, {Action: "submit", Method: "PATCH", Permission: "submit", Path: "/api/v1/orders/{orderId}/submit"},
	}}
	m.Fields = map[string]schema.Field{"reference": {Type: "string"}}
	if m.ValidatePortal() == nil {
		t.Fatal("accepted missing action")
	}
	a := schema.Action{Method: "PATCH", Path: "submit", From: schema.Strings{"draft"}, To: schema.Strings{"submitted"}}
	m.CustomActions = map[string]schema.Action{"submit": a}
	if err := m.ValidatePortal(); err != nil {
		t.Fatal(err)
	}
	a.Input = map[string]schema.Field{"reason": {Type: "string"}}
	m.CustomActions["submit"] = a
	if m.ValidatePortal() == nil {
		t.Fatal("accepted input without a binding")
	}
}

func TestWithdrawGeneratedWork(t *testing.T) {
	for _, name := range []string{"internal/modules/order/scenarios_gen_test.go", "internal/modules/order/http_scenarios_gen_test.go"} {
		t.Run(filepath.Base(name), func(t *testing.T) { checkWithdrawGeneratedWork(t, name) })
	}
}
func checkWithdrawGeneratedWork(t *testing.T, name string) {
	dir := t.TempDir()
	raw := []byte(banner + "package module\n")
	apply := func(files plan, dry bool) error { return files.apply(dir, "generate", options{dry: dry}, io.Discard) }
	if err := apply(plan{name: file{data: raw}}, false); err != nil {
		t.Fatal(err)
	}
	filePath := filepath.Join(dir, name)
	if err := (plan{}).apply(dir, "docs", options{}, io.Discard); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filePath); err != nil {
		t.Fatal("documentation refresh retired active work")
	}
	if err := apply(plan{}, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filePath); err != nil {
		t.Fatal("dry run removed file")
	}
	if err := apply(plan{}, false); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filePath); !os.IsNotExist(err) {
		t.Fatal("stale scenario survived")
	}
	if err := os.WriteFile(filePath, []byte("package module\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := apply(plan{name: file{data: raw}}, false); err == nil {
		t.Fatal("unmanaged collision overwritten")
	}
}

func TestReleaseOptions(t *testing.T) {
	var spec schema.Spec
	if err := applyModuleOptions(&spec, `{"release":{"version":1,"field":"evidence","approval":"approved","granted":"issued","minutes":1440}}`); err != nil {
		t.Fatal(err)
	}
}

func TestPortalReleaseMetadata(t *testing.T) {
	m := schema.Module{Spec: schema.Spec{Fields: map[string]schema.Field{"proof": {Type: "document", ReadPermission: "secret"}}, Portal: &schema.Portal{Version: 1, Title: "Request", Columns: []string{"proof"}}, Release: &schema.FileRelease{Version: 1, Field: "proof"}}}
	if m.ValidatePortal() == nil {
		t.Fatal("ordinary column exposes a restricted document")
	}
}

func TestCreatorScopedGeneration(t *testing.T) {
	startProject(t)
	run(t, true, "m", "draft", "-f", "title:string!", "--module-options", `{"recordScope":"creator"}`)
	run(t, true, "doctor", "--strict")
	run(t, false, "m", "unreviewed", "-f", "name:string!", "--module-options", `{"recordScope":"everyone"}`)
	run(t, true, "generate")
	mustContain(t, read(t, "internal/modules/draft/module_gen.go"), "createdBy")
}

func TestSharedRegisterGeneration(t *testing.T) {
	startProject(t)
	run(t, true, "m", "entry", "-f", "name:string!", "--module-options", `{"recordScope":"register","actions":["create","find","list"]}`)
	run(t, true, "doctor", "--strict")
	run(t, false, "m", "mutable", "-f", "name:string!", "--module-options", `{"recordScope":"register","actions":["create","find","update"]}`)
	run(t, false, "m", "hidden", "-f", "name:string!", "--module-options", `{"recordScope":"register","actions":["create"]}`)
	run(t, true, "generate")
	mustContain(t, read(t, "internal/modules/entry/module_gen.go"), "createdBy")
}
