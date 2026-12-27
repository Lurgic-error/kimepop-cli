package scaffold

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const workspaceFixture = `{"services":[
 {"name":"rates","databaseName":"rate_store","owns":["price"],"openapi":"rates.json","basePath":"/v1","metadata":{"team":"retail"}},
 {"name":"billing","owns":["invoice"]},
 {"name":"processor","runtime":"external","metadata":{"language":"Python"}}]}`
const apiFixture = `{"openapi":"3.0.3","paths":{"/rates/{id}":{"get":{"operationId":"price","x-permission":"rates:read","security":[{"staff":[]}],"responses":{"200":{}}}}}}`

func TestWorkspace(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "services.json", workspaceFixture)
	write(t, "rates.json", apiFixture)
	out := run(t, true, "workspace", "services.json", "build", "--dry-run")
	mustContain(t, out, "3 services", "2 Go", "2 owners", "1 operations")
	if _, err := os.Stat("build"); !os.IsNotExist(err) {
		t.Fatal("preview wrote output")
	}
	run(t, true, "workspace", "services.json", "build")
	if read(t, "build/services/rates/openapi.json") != apiFixture {
		t.Error("changed public contract")
	}
	mustContain(t, read(t, "build/services/rates/service.json"), "price", "rate_store", "retail")
	mustContain(t, read(t, "build/services/rates/kimepop.json"), "postgres", "enterprise")
	if _, err := os.Stat("build/services/processor/go.mod"); !os.IsNotExist(err) {
		t.Fatal("external boundary was made a Go service")
	}
	mustContain(t, read(t, "build/routes.json"), "/v1/rates/{id}", "rates:read")
	t.Chdir("build/services/rates")
	run(t, true, "m", "currency", "--fields", "code:string!")
	run(t, true, "g")
	run(t, true, "doctor")
	cmd := exec.Command("go", "test", "-count=1", "./...", "../billing/...")
	if raw, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, raw)
	}
	write(t, "contract_handlers.go", "// preserved")
	t.Chdir("../../..")
	run(t, false, "workspace", "services.json", "build")
	if read(t, "build/services/rates/contract_handlers.go") != "// preserved" {
		t.Fatal("overwrote local edits")
	}
}

func TestWorkspaceRejectsDrift(t *testing.T) {
	for i, tc := range [][2]string{
		{"billing", "../escape"}, {"billing", "rates"}, {"invoice", "price"}, {"rate_store", "billing"}, {"rates.json", "../rates.json"}, {"external", "unknown"}, {"rates.json", "absent.json"}, {"/v1", "/../hidden"},
	} {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			t.Chdir(t.TempDir())
			write(t, "services.json", strings.ReplaceAll(workspaceFixture, tc[0], tc[1]))
			write(t, "rates.json", apiFixture)
			run(t, false, "workspace", "services.json", "build")
			if _, err := os.Stat("build"); !os.IsNotExist(err) {
				t.Fatal("published invalid project")
			}
		})
	}
}

func TestWorkspaceValidatesContracts(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "services.json", workspaceFixture)
	for _, bad := range []string{"{", `{}`, strings.Replace(apiFixture, "price", "", 1), strings.Replace(apiFixture, "{id}", "{bad name}", 1), strings.Replace(apiFixture, "/rates/", "/../", 1)} {
		write(t, "rates.json", bad)
		run(t, false, "workspace", "services.json", "build")
	}
	write(t, "rates.json", apiFixture)
	write(t, "services.json", strings.Replace(workspaceFixture, `"name":"billing"`, `"name":"billing","openapi":"rates.json","basePath":"/v1"`, 1))
	run(t, false, "workspace", "services.json", "build")
	if _, err := os.Stat(filepath.Join("build", "go.work")); !os.IsNotExist(err) {
		t.Fatal("ambiguous routes written")
	}
}

func TestWorkspaceModules(t *testing.T) {
	t.Chdir(t.TempDir())
	const manifest = `{"services":[{"name":"warehouse","database":"sqlite","modules":{"asset":{"name":"asset","fields":{"name":"string!"}}}}]}`
	write(t, "services.json", manifest)
	run(t, true, "workspace", "services.json", "build")
	t.Chdir("build/services/warehouse")
	mustContain(t, read(t, "docs/API.md"), "/api/v1/assets")
	mustContain(t, read(t, "internal/modules/asset/asset.spec.json"), "name", "required")
	write(t, "internal/modules/asset/hooks.go", read(t, "internal/modules/asset/hooks.go")+"\n// keep this policy\n")
	run(t, true, "g")
	mustContain(t, read(t, "internal/modules/asset/hooks.go"), "keep this policy")
	run(t, true, "doctor")
	t.Chdir("../../..")
	for _, bad := range []string{strings.Replace(manifest, "asset", "../escape", 1), strings.Replace(manifest, "string!", "bad!", 1), strings.Replace(manifest, "\"name\":\"warehouse\"", "\"name\":\"warehouse\",\"runtime\":\"external\"", 1)} {
		write(t, "services.json", bad)
		run(t, false, "workspace", "services.json", "next", "--dry-run")
	}
}

func TestWorkspaceInheritedHeaders(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "services.json", workspaceFixture)
	const doc = `{"components":{"parameters":{"Version":{"in":"header","name":"If-Match","required":true}}},"paths":{"/rates":{"parameters":[{"$ref":"#/components/parameters/Version"},{"name":"Idempotency-Key","in":"header","required":true}],"post":{"operationId":"create","responses":{"201":{}}},"put":{"operationId":"update","parameters":[{"name":"If-Match","in":"header","required":false}],"responses":{"204":{}}}}}}`
	write(t, "rates.json", doc)
	w, err := loadWorkspace("services.json")
	if err != nil {
		t.Fatal(err)
	}
	if len(w.routes) != 2 || !w.routes[0].IfMatch || !w.routes[0].Idempotent || w.routes[1].IfMatch || !w.routes[1].Idempotent {
		t.Fatalf("lost header requirements: %+v", w.routes)
	}
	for _, ref := range []string{"#/components/parameters/Absent", "external.json"} {
		write(t, "rates.json", strings.Replace(doc, "#/components/parameters/Version", ref, 1))
		run(t, false, "workspace", "services.json", "build", "--dry-run")
	}
}

func prepareWorkspaceProcess(t *testing.T) {
	t.Helper()
	write(t, "services.json", `{"services":[{"name":"pricing","database":"sqlite","openapi":"contract.json","modules":{"price":{"name":"price","fields":{"name":"string!"}}}}]}`)
	write(t, "contract.json", `{"paths":{"/v2/prices/{id}":{"get":{"operationId":"find","x-permission":"price:read","responses":{"204":{}}}},"/v2/unbound":{"get":{"operationId":"unbound","x-permission":"price:read","responses":{"200":{}}}}}}`)
	run(t, true, "workspace", "services.json", "tree")
	t.Chdir("tree/services/pricing")

	write(t, "contract_handlers.go", `package main

import (
 "net/http"
 "kimepop.local/pricing/internal/core"
)
func endpoints(repo core.Repository) map[string]core.Endpoint {
 return map[string]core.Endpoint{"find": func(w http.ResponseWriter, r *http.Request, actor core.Record) {
  if r.PathValue("id")=="abc" && actor["tenantId"]=="north" {
   w.WriteHeader(204)
   return
  }
  w.WriteHeader(403)
 }}
}`)
}

func TestWorkspaceAnonymousContracts(t *testing.T) {
	t.Chdir(t.TempDir())
	const manifest = `{"services":[{"name":"catalog","anonymous":["view","report"],"openapi":"api.json"}]}`
	const api = `{"paths":{"/view":{"get":{"operationId":"view","security":[],"x-permission":"public","responses":{"200":{}}}},"/report":{"post":{"operationId":"report","security":[],"x-permission":"public","parameters":[{"in":"header","name":"Idempotency-Key","required":true}],"responses":{"202":{}}}}}}`
	write(t, "services.json", manifest)
	write(t, "api.json", api)
	run(t, true, "workspace", "services.json", "services")
	mustContain(t, read(t, "services/services/catalog/operations.json"), `"anonymous": true`)
	for _, bad := range []string{strings.Replace(manifest, "view", "absent", 1), strings.Replace(manifest, "view", "report", 1), strings.Replace(manifest, "openapi", "privateAPI", 1)} {
		write(t, "services.json", bad)
		run(t, false, "workspace", "services.json", "bad", "--dry-run")
	}
	write(t, "services.json", manifest)
	for _, bad := range []string{strings.Replace(api, "[]", "null", 1), strings.Replace(api, "[]", `[{"bearer":[]}]`, 1), strings.Replace(api, `"security":[],`, "", 1), strings.Replace(api, "public", "staff", 1), strings.Replace(api, "get", "delete", 1), strings.Replace(api, "true", "false", 1)} {
		write(t, "api.json", bad)
		run(t, false, "workspace", "services.json", "bad", "--dry-run")
	}
}

func TestDuplicateSecurityDeclarations(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "services.json", `{"services":[{"name":"catalog","anonymous":["view"],"openapi":"api.json"}]}`)
	for _, label := range []string{"security", "Security"} {
		write(t, "api.json", fmt.Sprintf(`{"paths":{"/view":{"get":{"operationId":"view","security":[{"bearer":[]}],"%s":[],"x-permission":"public","responses":{"200":{}}}}}}`, label))
		if _, err := loadWorkspace("services.json"); err == nil {
			t.Error("conflicting security declarations allowed public access")
		}
	}
}
