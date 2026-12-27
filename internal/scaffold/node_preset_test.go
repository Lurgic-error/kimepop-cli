package scaffold

import (
	"bytes"
	"encoding/json"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"os"
	"slices"
	"strings"
	"testing"
)

const openAPIPath = "internal/modules/openapi.json"

func document(t *testing.T) object {
	t.Helper()
	var doc object
	if err := loadJSON(openAPIPath, &doc); err != nil {
		t.Fatal(err)
	}
	return doc
}
func property(t *testing.T, v object, keys ...string) object {
	t.Helper()
	for _, k := range keys {
		next, ok := v[k].(object)
		if !ok {
			t.Fatalf("missing %s under %v", k, keys)
		}
		v = next
	}
	return v
}
func mustContain(t *testing.T, raw string, keys ...string) {
	t.Helper()
	for _, k := range keys {
		if !strings.Contains(raw, k) {
			t.Errorf("missing %q", k)
		}
	}
}
func refused(t *testing.T, args ...string) string {
	t.Helper()
	var out bytes.Buffer
	err := Run(args, &out)
	if err == nil {
		t.Fatalf("%v unexpectedly succeeded", args)
	}
	return out.String() + err.Error()
}

func TestNodeActorSchemas(t *testing.T) {
	startProject(t)
	props := func() object { return property(t, document(t), "components", "schemas", "ActorSnapshot", "properties") }
	base := read(t, openAPIPath)
	for _, name := range []string{"userId", "email", "fullName"} {
		field := property(t, props(), name)
		if field["type"] != "string" || field["format"] == nil && field["example"] == nil {
			t.Errorf("incomplete core actor field %s", name)
		}
	}
	// A caller editing a schema must not change later projects' defaults.
	snapshot := (project{}).schemas()
	delete(property(t, snapshot, "ActorSnapshot", "properties"), "email")
	if len(property(t, (project{}).schemas(), "ActorSnapshot", "properties")) != 3 {
		t.Fatal("mutable global actor schema")
	}
	if len(props()) != 3 || property(t, props(), "userId")["example"] != "u-10231" || property(t, props(), "fullName")["example"] != "Grace Mushi" || property(t, props(), "email")["format"] != "email" {
		t.Error("core actor schema")
	}
	old := read(t, "kimepop.json")
	for _, invalid := range []string{"{", "null", "[]", "42", `{"actor":null}`} {
		write(t, "kimepop.json", invalid)
		mustContain(t, refused(t, "g"), "kimepop.json")
		if read(t, openAPIPath) != base {
			t.Fatal("published invalid actor schema")
		}
	}
	write(t, "kimepop.json", `{"name":"inventory","database":"postgres","actor":{"office":{"description":"Office name","example":"x */"},"pathName":{"example":"reports/2026/q1.csv"},"joined":"date","verified":"boolean","zone":"number"}}`)
	run(t, true, "g")
	a := props()
	if len(a) != 8 || property(t, a, "office")["description"] != "Office name" || property(t, a, "office")["example"] != "x */" || property(t, a, "pathName")["example"] != "reports/2026/q1.csv" || property(t, a, "joined")["format"] != "date-time" {
		t.Error("actor type, example or description lost")
	}
	if _, ok := property(t, a, "zone")["description"]; ok {
		t.Error("unexpected description")
	}
	mustContain(t, read(t, "internal/modules/registry_gen.go"), "office", "joined", "verified")
	if run(t, true, "g") != "" {
		t.Error("unstable actor generation")
	}
	write(t, "kimepop.json", old)
	run(t, true, "g")
	if read(t, openAPIPath) != base {
		t.Error("default schema did not round-trip")
	}
}

func TestNodeAuthSchema(t *testing.T) {
	iamModules(t)
	if strings.Contains(read(t, openAPIPath), "<%") {
		t.Error("unrendered template tag")
	}
	doc := document(t)
	for _, name := range []string{"login", "refresh", "logout", "me", "change-password"} {
		method := "post"
		if name == "me" {
			method = "get"
		}
		op := property(t, doc, "paths", "/api/v1/auth/"+name, method)
		security, ok := op["security"].([]any)
		public := name == "login" || name == "refresh"
		if !ok || public != (len(security) == 0) {
			t.Errorf("%s security", name)
		}
		if !public {
			mustContain(t, string(pretty(security)), "bearerAuth")
		}
		raw := string(pretty(op))
		mustContain(t, raw, "Identity and Access - Authentication")
		if public {
			mustContain(t, raw, "#/components/schemas/AuthenticatedUser", "accessToken", "refreshToken")
		}
		if name == "login" {
			property(t, op, "responses", "429")
		}
		if name == "change-password" {
			mustContain(t, raw, "sessionsRevoked", "15 minutes", "cannot be revoked", "changed")
		}
		if strings.Contains(raw, "schemas/user") {
			t.Error("auth exposes internal entity")
		}
	}
	for _, k := range []string{"passwordHash", "refreshTokenHash", "credentialRevision"} {
		if strings.Contains(string(pretty(doc)), k) {
			t.Errorf("documented secret %s", k)
		}
	}
}

func TestNodePresetBoundaries(t *testing.T) {
	t.Chdir(t.TempDir())
	mustContain(t, refused(t, "add-iam"), "create-project")
	startProject(t)
	for _, dir := range []string{"users", "roles", "sessions", "auth"} {
		if _, err := os.Stat("internal/modules/" + dir); !os.IsNotExist(err) {
			t.Fatal("unexpected IAM")
		}
	}
	run(t, true, "add-iam")
	for _, name := range []string{"users", "sessions", "roles"} {
		dir := "internal/modules/" + name + "/"
		mustContain(t, read(t, dir+"module_gen.go"), "Authorize:", "permit", "domain.Permit")
	}
	if _, err := os.Stat("internal/modules/auth/auth.spec.json"); !os.IsNotExist(err) {
		t.Error("synthetic auth module")
	}
	const spec = "internal/modules/users/user.spec.json"
	const hook = "internal/modules/users/hooks.go"
	before, starter := read(t, spec), read(t, hook)
	var s schema.Spec
	if err := json.Unmarshal([]byte(before), &s); err != nil {
		t.Fatal(err)
	}
	pass := s.Fields["password"]
	if pass.MinLength == nil || *pass.MinLength != identity.MinimumLength || !pass.InputOnly || pass.Trim == nil || *pass.Trim || !s.Fields["passwordHash"].Internal || !s.Fields["email"].Lowercase || slices.Contains(s.Actions, "delete") || !slices.Contains(s.Actions, "changeStatus") || !slices.Contains(s.Statuses, "suspended") {
		t.Error("unsafe user preset")
	}
	paths := property(t, document(t), "paths")
	property(t, paths, "/api/v1/users/{userId}/status", "patch")
	if property(t, paths, "/api/v1/users/{userId}")["delete"] != nil {
		t.Error("hard delete enabled")
	}
	edited := strings.Replace(before, "{", `{"description":"edited",`, 1)
	write(t, spec, edited)
	write(t, hook, starter+"// edited\n")
	mustContain(t, refused(t, "add-iam"), "--force")
	if read(t, spec) != edited || read(t, hook) != starter+"// edited\n" {
		t.Error("refusal wrote files")
	}
	run(t, true, "add-iam", "--force")
	if read(t, spec) != before || read(t, hook) != starter {
		t.Error("partial reset")
	}
	run(t, true, "doctor")
}

func TestNodeRegistry(t *testing.T) {
	if len((project{}).registry()) != 0 {
		t.Error("empty project grants permissions")
	}
	startProject(t)
	run(t, true, "add-iam")
	run(t, true, "m", "client")
	run(t, true, "add-sub-module", "client", "sale")
	const file = "internal/modules/roles/permissions.json"
	var list []string
	if err := loadJSON(file, &list); err != nil {
		t.Fatal(err)
	}
	if !slices.IsSorted(list) || len(slices.Compact(slices.Clone(list))) != len(list) {
		t.Error("registry duplicates or ordering")
	}
	for _, k := range []string{"*", "client:*", "sale:create", "user:read", "role:read", "session:read"} {
		if !slices.Contains(list, k) {
			t.Errorf("missing %s", k)
		}
	}
	original := read(t, file)
	write(t, file, `["*"]`)
	mustContain(t, run(t, true, "doctor", "--no-exit-code"), "FAIL", file)
	run(t, true, "g", "client")
	if read(t, file) != original {
		t.Error("targeted refresh failed")
	}
	write(t, seedPath, `[{"name":"owner","permissions":["client:*","unknown:read"]}]`)
	mustContain(t, run(t, true, "doctor", "--no-exit-code"), "unknown:read", "owner")
}

func TestNodeStateAbsent(t *testing.T) {
	startProject(t)
	if err := os.Remove(stateFile); err != nil {
		t.Fatal(err)
	}
	run(t, true, "m", "sale")
	data := read(t, stateFile)
	mustContain(t, data, "internal/modules/sale/hooks.go")
	if strings.Contains(data, "kimepopVersion") || strings.Contains(data, "\\") {
		t.Error("unrequested version or nonportable path")
	}
}
