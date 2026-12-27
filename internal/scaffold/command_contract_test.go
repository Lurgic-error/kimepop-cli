package scaffold

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestCommandResponseContract(t *testing.T) {
	s, err := parseSpec([]byte(`{"name":"case","fields":{"name":"string!"},"customActions":{"rename":{"method":"PATCH","path":"rename","event":"RENAMED","permission":"case:rename","replaySeconds":300,"input":{"label":"string!"},"set":{"name":"input.label"}}}}`), false)
	if err != nil {
		t.Fatal(err)
	}
	m, err := compile("case", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := (project{modules: map[string]schema.Module{"case": m}}).docs()
	var contract map[string]any
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatal(err)
	}
	read := func(keys ...string) any {
		var cur any = contract
		for _, k := range append([]string{"paths", "/api/v1/cases/{caseId}/rename", "patch", "responses"}, keys...) {
			obj, _ := cur.(map[string]any)
			cur = obj[k]
		}
		return cur
	}
	if got := read("200", "content", "application/json", "schema", "properties", "data", "$ref"); got != "#/components/schemas/case" {
		t.Errorf("response record = %v", got)
	}
	for _, code := range []string{"400", "401", "403", "404", "409", "412", "500"} {
		if got := read(code, "content", "application/json", "schema", "properties", "error", "properties", "code", "type"); got != "string" {
			t.Errorf("missing %s error body", code)
		}
	}
}

// Exercise normal generation, including unchanged authored hooks on regeneration.
func TestGeneratedCommandBoundary(t *testing.T) {
	startProject(t)
	run(t, true, "m", "claim")
	write(t, "internal/modules/claim/claim.spec.json", `{"name":"claim","fields":{"name":"string!"},"customActions":{"assign":{"input":{"label":"string!","amount":"integer!","enabled":"boolean"},"set":{"name":"input.label"},"event":"ASSIGNED"},"calculate":{"target":"query","output":{"fee":"integer!"}},"notify":{"target":"collection","event":"NOTIFIED"}}}`)
	run(t, true, "generate")
	run(t, true, "generate")
	mustContain(t, refused(t, "doctor", "--strict"), "action_calculate.go", "action_notify.go")
	for _, name := range []string{"calculate", "notify"} {
		mustContain(t, read(t, "internal/modules/claim/action_"+name+".go"), "core.Reject(")
	}
	source := read(t, "internal/application/claim/ports_gen.go")
	mustContain(t, source, "type AssignRequest struct", "type AssignResponse struct", "type CalculateResponse struct", "type NotifyRequest struct")
	mustContain(t, read(t, "internal/modules/claim/module_gen.go"), "usecase.AssignRequest", "usecase.CalculateResponse")

	if testing.Short() {
		return
	}
	// Execute an external consumer of the generated package without modifying
	// the application's sources, including the authored extension points.
	testDir := t.TempDir()
	write(t, filepath.Join(testDir, "check.go"), `package main
 import (
 "net/http/httptest"
 "strings"
 "testing"
 "kimepop.local/inventory/internal/core"
 "kimepop.local/inventory/internal/store"
 claim "kimepop.local/inventory/internal/modules/claim"
 )
 func TestUnavailable(t *testing.T){
  mods:=[]core.Module{claim.Definition()}
  db, err:=store.Open(t.Context(),"sqlite",":memory:",mods)
  if err!=nil{t.Fatal(err)}
  defer db.Close()
  api:=httptest.NewServer(core.Handler(db,mods,core.Auth{Dev:true},nil))
  defer api.Close()
  query,err:=api.Client().Get(api.URL+"/api/v1/claims/calculate")
  if err!=nil{t.Fatal(err)}
  query.Body.Close()
  notify,err:=api.Client().Post(api.URL+"/api/v1/claims/notify","application/json",strings.NewReader("{}"))
  if err!=nil{t.Fatal(err)}
  notify.Body.Close()
  if query.StatusCode!=422 || notify.StatusCode!=422{t.Fatalf("unimplemented query %d and command %d",query.StatusCode,notify.StatusCode)}
  var n int
  if err=db.QueryRow("SELECT count(*) FROM kp_audit").Scan(&n);err!=nil||n!=0{t.Fatalf("unexpected business writes %d: %v",n,err)}
 }
 `)
	root, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	overlay, err := json.Marshal(map[string]any{"Replace": map[string]string{filepath.Join(root, "consumer_test.go"): filepath.Join(testDir, "check.go")}})
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(testDir, "overlay.json")
	write(t, file, string(overlay))
	cmd := exec.Command("go", "test", "-overlay", file, "-run", "^TestUnavailable$", "-count=1", ".")
	cmd.Env = append(os.Environ(), "GOWORK=off")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("generated command API: %v %s", err, out)
	}
}
