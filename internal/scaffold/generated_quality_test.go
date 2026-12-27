package scaffold

import (
	"os/exec"
	"strings"
	"testing"
)

func runQualityTests(t *testing.T, pkg, wantFailure string) string {
	t.Helper()
	out, err := exec.Command("go", "test", "-count=1", "-v", pkg).CombinedOutput()
	if wantFailure == "" {
		if err != nil {
			t.Fatalf("generated module tests failed: %v\n%s", err, out)
		}
	} else if err == nil || !strings.Contains(string(out), "--- FAIL: "+wantFailure+" ") {
		t.Fatalf("expected a failure in %s, got %v\n%s", wantFailure, err, out)
	}
	return string(out)
}

func TestGeneratedLifecycleRegeneration(t *testing.T) {
	startProject(t)
	run(t, true, "m", "claim", "-f", "name:string!,privateNote:encrypted", "--statuses", "draft,active,archived")
	run(t, true, "add-sub-module", "claim", "device", "-f", "serial:string!")
	const parent = "internal/modules/claim/"
	const child = parent + "device/"
	const hooks = "hooks_test.go"
	original := read(t, parent+hooks)
	local := read(t, child+hooks) + "\n// TODO: document the device review policy.\n"
	write(t, child+hooks, local)
	// Use the emitted contract store and actual module hooks. This project test
	// must keep working when a new required field enters the generated fixtures.
	const lifecycle = `package modules
	import "testing"

	func TestClaimLifecycle(t *testing.T) {
		for _, m := range All {
			if m.Key != "claim" { continue }
			db := &contractStore{}
			input := map[string]any{"name":"screen"}
			if _, added := m.Fields["priority"]; added {
				if db.execute(t, m, "create", input) == nil || db.saved != nil {
					t.Fatal("accepted a missing priority")
				}
				input["priority"] = "standard"
			}
			step := func(action string, fields map[string]any, version int, status string) {
				t.Helper()
				if err := db.execute(t, m, action, fields); err != nil { t.Fatal(err) }
				if db.saved["version"] != version { t.Fatalf("wrong version after %s", action) }
				if db.saved["status"] != status || db.saved["isArchived"] != (status == "archived") {
					t.Fatalf("wrong state after %s", action)
				}
				db.current = db.saved
			}
			step("create", input, 1, "draft")
			step("update", map[string]any{"name":"display"}, 2, "draft")
			step("archive", map[string]any{"reason":"duplicate"}, 3, "archived")
			step("restore", map[string]any{}, 4, "draft")
			return
		}
		t.Fatal("missing claim module")
	}
	`
	write(t, "internal/modules/claim_lifecycle_test.go", lifecycle)
	check := func() {
		t.Helper()
		out := runQualityTests(t, "./internal/modules/...", "")
		mustContain(t, out, "--- PASS: TestClaimLifecycle ", "--- PASS: TestReferenceContracts/")
		for _, name := range []string{"TestGeneratedContract", "TestCreateExample", "TestEntityExample", "TestValidationBoundary"} {
			if strings.Count(out, "--- PASS: "+name+" ") != 2 {
				t.Fatalf("expected %s to pass in both parent and child\n%s", name, out)
			}
		}
	}
	check()
	for _, edit := range []struct{ path, name, field string }{
		{parent + "claim.spec.json", "priority", "enum"},
		{child + "device.spec.json", "quantity", "integer"},
	} {
		var spec object
		if err := loadJSON(edit.path, &spec); err != nil {
			t.Fatal(err)
		}
		field := object{"type": edit.field, "required": true}
		if edit.field == "enum" {
			field["values"] = []string{"standard", "urgent"}
		}
		property(t, spec, "fields")[edit.name] = field
		write(t, edit.path, string(pretty(spec)))
	}
	run(t, true, "generate")
	if read(t, parent+hooks) != original || read(t, child+hooks) != local || read(t, "internal/modules/claim_lifecycle_test.go") != lifecycle {
		t.Fatal("regeneration changed authored tests")
	}
	mustContain(t, read(t, parent+"fixtures_gen_test.go"), "priority", "standard")
	mustContain(t, read(t, child+"fixtures_gen_test.go"), "quantity")
	check()

	// A broken version increment in this disposable service must fail the
	// lifecycle test for the expected reason, not merely fail to compile.
	const implementation = "internal/application/write.go"
	code := read(t, implementation)
	write(t, implementation, strings.Replace(code, "version = old + 1", "version = old", 1))
	mustContain(t, runQualityTests(t, "./internal/modules", "TestClaimLifecycle"), "wrong version after update")
}

func TestGeneratedRestrictedContracts(t *testing.T) {
	startProject(t)
	run(t, true, "m", "memo")
	run(t, true, "m", "claim")
	write(t, "internal/modules/memo/memo.spec.json", `{"name":"memo","fields":{"title":"string!"},"actions":[],"bulk":false}`)
	write(t, "internal/modules/claim/claim.spec.json", `{"name":"claim","fields":{"title":"string!"},"actions":["find","restore","delete"],"bulk":false,"permissions":{"read":"review:read","restore":"review:restore","delete":"review:delete"}}`)
	run(t, true, "generate")
	paths := property(t, document(t), "paths")
	const claims = "/api/v1/claims"
	const item = claims + "/{claimId}"
	want := map[string]map[string]string{
		claims + "/lookup": {"get": "review:read"},
		item:               {"get": "review:read", "delete": "review:delete"},
		item + "/restore":  {"patch": "review:restore"},
	}
	for path := range paths {
		if strings.HasPrefix(path, "/api/v1/memos") || strings.HasPrefix(path, claims) && want[path] == nil {
			t.Errorf("unexpected route %s", path)
		}
	}
	for path, methods := range want {
		ops := property(t, paths, path)
		if len(ops) != len(methods) {
			t.Errorf("unexpected methods on %s", path)
		}
		for method, grant := range methods {
			if property(t, ops, method)["x-permission"] != grant {
				t.Errorf("incorrect permission on %s %s", method, path)
			}
		}
	}
	for _, pkg := range []string{"./internal/modules/memo", "./internal/modules/claim"} {
		out := runQualityTests(t, pkg, "")
		mustContain(t, out, "--- PASS: TestGeneratedContract ", "--- PASS: TestCreateExample ", "--- PASS: TestEntityExample ")
	}
	const module = "internal/modules/claim/module_gen.go"
	write(t, module, strings.ReplaceAll(read(t, module), "review:read", "claim:read"))
	mustContain(t, runQualityTests(t, "./internal/modules/claim", "TestGeneratedContract"), "wrong permission")
}
