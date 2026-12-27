package scaffold

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func run(t *testing.T, ok bool, args ...string) string {
	t.Helper()
	var buf bytes.Buffer
	err := Run(args, &buf)
	if (err == nil) != ok {
		t.Fatalf("command %v: %v\n%s", args, err, buf.String())
	}
	return buf.String()
}

func read(t *testing.T, file string) string {
	t.Helper()
	b, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func write(t *testing.T, file, data string) {
	t.Helper()
	if err := os.WriteFile(file, []byte(data), 0644); err != nil {
		t.Fatal(err)
	}
}

func TestCLI(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "demo", "--dry-run")
	run(t, false, "new", "../escape")
	run(t, false, "new", "demo", "--db", "invalid")
	run(t, true, "create-project", "demo", "--db", "sqlite")
	run(t, false, "create-project", "demo")
	t.Chdir("demo")
	run(t, false, "m", "../bad")
	run(t, false, "m", "people", "-f", "id:string")
	run(t, false, "m", "people", "-f", "name:enum()")
	run(t, false, "m", "people", "-f", "missing:ref(noSuchModule)")
	run(t, true, "m", "people", "--dry-run")
	run(t, true, "m", "people", "--fields", "name:string!,tags:string[],role:enum(A,B)!")
	run(t, false, "m", "person")
	run(t, false, "m", "people")
	run(t, false, "add-sub-module", "people", "task", "--fields", "person:string")
	run(t, false, "doctor", "--strict")
	run(t, true, "doctor", "--strict", "--no-exit-code")
	run(t, true, "doctor")
	const dir = "internal/modules/people/"
	spec := dir + "person.spec.json"
	old := read(t, spec)
	write(t, spec, strings.Replace(old, `"name": "people"`, `"name": "people", "unknown": false`, 1))
	run(t, false, "generate")
	write(t, spec, strings.Replace(old, `"fields": {`, `"fields": {"phone":{"type":"string"},`, 1))
	write(t, dir+"hooks.go", read(t, dir+"hooks.go")+"\n// handwritten\n")
	run(t, false, "doctor")
	run(t, true, "g", "people", "--dry-run")
	run(t, false, "doctor")
	t.Chdir("internal")
	run(t, true, "generate", "people")
	if got := run(t, true, "generate"); got != "" {
		t.Fatalf("not idempotent: %s", got)
	}
	if !strings.Contains(read(t, "../docs/API.md"), "phone") {
		t.Fatal("new field missing")
	}
	if !strings.Contains(read(t, "modules/people/hooks.go"), "handwritten") {
		t.Fatal("hooks overwritten")
	}
	write(t, "core/read.go", "stale")
	run(t, false, "doctor")
	run(t, true, "upgrade", "--dry-run")
	if read(t, "core/read.go") != "stale" {
		t.Fatal("dry-run wrote files")
	}
	run(t, true, "upgrade", "--allow-dirty")
	run(t, true, "doctor")
	run(t, true, "generate", "people", "--force")
	if strings.Contains(read(t, "modules/people/hooks.go"), "handwritten") {
		t.Fatal("force skipped hooks")
	}
}

func TestUnsafeDestination(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "demo")
	t.Chdir("demo")
	target := filepath.Join(t.TempDir(), "file")
	write(t, target, "untouched")
	if err := os.Symlink(target, "internal/modules/danger"); err != nil {
		t.Skip(err)
	}
	run(t, false, "m", "danger")
	if read(t, target) != "untouched" {
		t.Fatal("followed symlink")
	}
}

func TestGeneratedAPI(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a generated project")
	}
	integration := read(t, "testdata/api_test.go")
	db := read(t, "testdata/db_test.go")
	t.Chdir(t.TempDir())
	run(t, true, "new", "inventory")
	t.Chdir("inventory")
	run(t, true, "m", "asset", "-f", "name:string!,category:enum(ICT,Vehicle)!,tags:string[],price:number,issuedAt:date", "--domain", "assetManagement", "-s", "draft,active,issued,archived")
	run(t, true, "add-sub-module", "asset", "repair", "--fields", "description:text!")
	file := "internal/modules/asset/asset.spec.json"
	spec := read(t, file)
	spec = strings.Replace(spec, `"name": {`, `"name": {"unique":true,`, 1)
	spec = strings.Replace(spec, `"fields": {`, `"transitions":{"draft":["active"],"active":["issued"]},
 "customActions":{"issue":{"method":"PATCH","path":"issue","from":["active"],"to":"issued","event":"ISSUED","set":{"issuedAt":"now"}}},
 "fields": {`, 1)
	write(t, file, spec)
	run(t, true, "g")
	run(t, true, "doctor")
	write(t, "db_test.go", db)
	write(t, "api_test.go", integration)
	cmd := exec.Command("go", "test", "-count=1", "-v", "./...")
	cmd.Env = append(os.Environ(), "GOWORK=off")
	result, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("generated tests failed: %v\n%s", err, result)
	}
	t.Log(string(result))
}

func TestNames(t *testing.T) {
	for _, v := range []struct{ input, entity, route string }{
		{"people", "person", "people"}, {"statuses", "status", "statuses"},
		{"equipment", "equipment", "equipment"}, {"cases", "case", "cases"},
		{"paymentRequests", "paymentRequest", "payment-requests"}, {"categories", "category", "categories"},
	} {
		entity, plural, _ := names(v.input, "", "")
		if entity != v.entity || plural != v.route {
			t.Errorf("%s: %s/%s", v.input, entity, plural)
		}
	}
}
