package scaffold

import (
	"io"
	"os"
	"os/exec"
	"strings"
	"testing"
)

func startProject(t *testing.T) {
	t.Helper()
	t.Chdir(t.TempDir())
	run(t, true, "new", "inventory")
	t.Chdir("inventory")
}

func TestInstallIAM(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam", "--dry-run")
	if _, err := os.Stat("internal/modules/users"); !os.IsNotExist(err) {
		t.Fatal("dry run wrote IAM")
	}
	run(t, true, "add-iam")
	run(t, false, "add-iam")
	run(t, true, "m", "product")
	run(t, true, "doctor")
	if !strings.Contains(read(t, "internal/modules/roles/permissions.json"), "product:read") {
		t.Fatal("missing new permission")
	}
	seed := "internal/modules/roles/seed/roles.json"
	write(t, seed, `[{"name":"test","permissions":["missing:permission"]}]`)
	run(t, false, "doctor")
	run(t, true, "add-iam", "--force")
	run(t, true, "doctor")
}

func TestStaticNodeImport(t *testing.T) {
	startProject(t)
	dir := "../node/src/modules/invoice"
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	write(t, "../node/kimepop.config.js", `module.exports={actor:{office:{type:'string',index:true}}};`)
	file := dir + "/invoice.spec.js"
	write(t, file, `module.exports = {name: "invoice", fields:{number:"string!",}, display:"number"};`)
	run(t, true, "import-node", "../node", "--dry-run")
	run(t, true, "import-node", "../node")
	run(t, true, "doctor")
	if !strings.Contains(read(t, "docs/API.md"), "/api/v1/invoices") {
		t.Fatal("missing route")
	}
	run(t, false, "import-node", "../node")
}

func TestAdvancedSpecs(t *testing.T) {
	for name, fields := range map[string]string{
		"fieldOptions": `"fields":{"title":{"type":"string","immutable":true,"trim":true,"lowercase":true,"searchable":true,"filterable":false,"inList":false},"secret":{"inputOnly":true},"code":{"internal":true}}`,
		"copy":         `"fields":{"client":{"type":"ref","to":"client","copy":{"displayName":"name"},"mode":"sync"},"friends":"ref(client)[]","owner":{"type":"ref","to":"client","check":false}}`,
		"actions":      `"fields":{},"statuses":["new","yes","no"],"customActions":{"decide":{"from":"new","to":["yes","no"],"input":{"confirmed":"boolean!"},"event":"DECIDED"},"count":{"target":"query","uses":["client"]},"send":{"target":"collection","transaction":true,"event":"SENT"}}`,
	} {
		t.Run(name, func(t *testing.T) {
			startProject(t)
			run(t, true, "m", "client", "-f", "name:string!")
			run(t, true, "m", "sale")
			write(t, "internal/modules/sale/sale.spec.json", `{"name":"sale",`+fields+"}")
			run(t, true, "generate")
			run(t, true, "doctor")
		})
	}
}

func TestMigrateOldProject(t *testing.T) {
	old := read(t, "testdata/legacy_main.txt")
	startProject(t)
	write(t, "main.go", old)
	write(t, "go.mod", "module kimepop.local/inventory\n\ngo 1.26.0\n")
	run(t, true, "upgrade", "--dry-run")
	if read(t, "main.go") != old {
		t.Fatal("changed main on preview")
	}
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") == old {
		t.Fatal("old starter not upgraded")
	}
	cmd := exec.Command("go", "build", "-mod=readonly", "./...")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%s: %v", out, err)
	}
}

func TestGeneratedParity(t *testing.T) {
	if testing.Short() {
		t.Skip("builds generated project")
	}
	base := read(t, "testdata/db_test.go")
	checks := read(t, "testdata/parity_test.go")
	startProject(t)
	write(t, "kimepop.json", `{"name":"inventory","database":"postgres","actor":{"employeeId":{"type":"string","index":true}}}`)
	run(t, true, "add-iam")
	run(t, true, "m", "client")
	run(t, true, "m", "job", "-f", "client:ref(client)!")
	run(t, true, "m", "sale")
	write(t, "internal/modules/client/client.spec.json", `{"name":"client","fields":{"name":"string!","region":"string","code":"string","oneTime":{"inputOnly":true}},"indexes":[{"fields":{"region":1,"name":1},"options":{"unique":true}},{"fields":{"code":1},"options":{"unique":true,"partialFilterExpression":{"region":"A"},"collation":{"locale":"en","strength":2}}}],"customActions":{"rename":{"event":"RENAMED","input":{"text":"string!"},"set":{"name":"input.text"}}}}`)
	write(t, "internal/modules/sale/sale.spec.json", `{"name":"sale","fields":{
 "client":{"type":"ref","to":"client","copy":{"clientName":"name"},"mode":"sync","onArchive":"restrict"},
 "job":{"type":"ref","to":"job","within":"client"},"snapshot":{"type":"ref","to":"client","copy":{"original":"name"}},
 "friends":"ref(client)[]","note":"string"},"statuses":["draft","paid","partial"],
 "customActions":{"summary":{"target":"query","input":{"client":"ref(client)!"},"uses":["client"]},
 "dispatch":{"target":"collection","uses":["client"],"transaction":true,"input":{"client":"ref(client)!","fail":"boolean!"},"event":"DISPATCHED"},
 "pay":{"from":"draft","to":["paid","partial"],"set":{"note":{"literal":"done"}},"input":{"paid":"boolean!"},"event":"PAID"}}}`)
	run(t, true, "generate")
	write(t, "db_test.go", base)
	write(t, "parity_test.go", checks)
	for action, body := range map[string]string{
		"summary":  `data,err:=ctx.Find("client",ctx.Input["client"].(string));ctx.Data=data;return err`,
		"dispatch": `_,err:=ctx.Call("client","rename",ctx.Input["client"].(string),core.Record{"text":"After"});if err!=nil{return err};if ctx.Input["fail"]==true{return core.Reject("rollback")};return nil`,
		"pay":      `ctx.Status="partial";if ctx.Input["paid"]==true{ctx.Status="paid"};return nil`,
	} {
		file := "internal/modules/sale/action_" + action + ".go"
		write(t, file, strings.Replace(read(t, file), `return core.Reject("This command requires an implementation.")`, body, 1))
	}
	run(t, true, "generate")
	cmd := exec.Command("go", "test", "-v", "-count=1", ".")
	cmd.Env = append(os.Environ(), "GOWORK=off")
	result, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%s: %v", result, err)
	}
	t.Log(string(result))
}

func TestSeedIAM(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam")
	cmd := exec.Command("go", "run", ".", "seed-iam")
	cmd.Env = append(os.Environ(), "GOWORK=off", "DB_DRIVER=sqlite", "DATABASE_URL=seed.db", "IAM_ADMIN_EMAIL=first@example.org")
	cmd.Stdin = strings.NewReader("temporary-" + t.Name() + "\n")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("seed failed: %v %s", err, out)
	}
}

func TestGeneratedBoundaries(t *testing.T) {
	startProject(t)
	for _, dep := range []string{"robertkrimen/otto", "golang.org/x/mod ", "gopkg.in/sourcemap.v1"} {
		if strings.Contains(read(t, "go.mod"), dep) {
			t.Errorf("CLI dependency %s in API", dep)
		}
	}
	run(t, true, "m", "client")
	// A SQL or HTTP dependency leaking into a use case would make the logic
	// impossible to use in another adapter without pulling those packages in.
	query := exec.Command("go", "list", "-deps", "./internal/application")
	data, err := query.CombinedOutput()
	if err != nil {
		t.Fatalf("missing standalone application layer: %s", data)
	}
	for _, dep := range strings.Fields(string(data)) {
		if dep == "net/http" || dep == "database/sql" || strings.HasSuffix(dep, "/internal/store") {
			t.Errorf("application depends on %s", dep)
		}
	}
}

func TestOpenAPIAndReference(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam")
	run(t, true, "m", "customer", "-f", "name:string!")
	run(t, true, "m", "invoice", "-f", "customer:ref(customer)!")
	doc := read(t, "internal/modules/openapi.json")
	for _, k := range []string{"/api/v1/auth/login", "/api/v1/auth/change-password", "ActorSnapshot", "includeArchived", "/api/v1/auth/refresh"} {
		if !strings.Contains(doc, k) {
			t.Errorf("missing %s", k)
		}
	}
	if strings.Contains(doc, "passwordHash") || strings.Contains(doc, "refreshTokenHash") {
		t.Error("credential fields advertised")
	}
	if !strings.Contains(read(t, "docs/API.md"), "Referenced by") {
		t.Error("missing reverse references")
	}
	if !strings.Contains(read(t, "docs/_generated/KIMEPOP.md"), "customActions") {
		t.Error("no project spec reference")
	}
}

func TestRejectUnsafeIAMDrift(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam")
	path := "internal/modules/users/user.spec.json"
	write(t, path, strings.ReplaceAll(read(t, path), `"internal": true`, `"internal": false`))
	run(t, false, "generate")
}

func TestInvalidIndexFailsBeforeWriting(t *testing.T) {
	startProject(t)
	run(t, true, "m", "student")
	write(t, "internal/modules/student/student.spec.json", `{"name":"student","fields":{},"indexes":[{"fields":{"missing":1}}]}`)
	run(t, false, "generate")
}

func TestMissingIAMSeedCannotDisableGuards(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam")
	if err := os.Remove("internal/modules/roles/seed/roles.json"); err != nil {
		t.Fatal(err)
	}
	run(t, false, "generate")
}

func TestAuthoredSubscribers(t *testing.T) {
	startProject(t)
	run(t, true, "m", "client")
	file := "internal/modules/client/events.go"
	if _, err := os.Stat(file); err != nil {
		t.Fatal("no authored event subscriber")
	}
	write(t, file, `package module
import "kimepop.local/inventory/internal/core"
var Received []core.Event
func OnEvent(e core.Event){Received=append(Received,e)}
`)
	run(t, true, "generate")
	write(t, "events_test.go", `package main
import(
 "testing"
 "net/http/httptest"
 "strings"
 "kimepop.local/inventory/internal/core"
 "kimepop.local/inventory/internal/modules"
 client "kimepop.local/inventory/internal/modules/client"
 "kimepop.local/inventory/internal/store"
)
func TestCommit(t *testing.T){
 db,err:=store.Open(t.Context(),"sqlite",":memory:",modules.All)
 if err!=nil{t.Fatal(err)}
 defer db.Close()
 h:=core.Handler(db,modules.All,core.Auth{Dev:true},modules.OpenAPI)
 for _,item:=range []struct{body string;code,count int}{{"[{},null]",400,0},{"[{}]",201,1}}{
  req:=httptest.NewRequest("POST","/api/v1/clients/bulk",strings.NewReader(item.body))
  req.Header.Set("X-Correlation-ID","trace")
  w:=httptest.NewRecorder()
  h.ServeHTTP(w,req)
  if w.Code!=item.code||len(client.Received)!=item.count{t.Fatal(w.Code,len(client.Received))}
 }
 if client.Received[0].CorrelationID!="trace"{t.Fatal("trace lost")}
}
`)
	if b, err := exec.Command("go", "test", ".").CombinedOutput(); err != nil {
		t.Fatalf("%s", b)
	}
}

func TestStaleModuleAndAction(t *testing.T) {
	startProject(t)
	run(t, true, "m", "client")
	spec := "internal/modules/client/client.spec.json"
	write(t, spec, `{"name":"client","fields":{},"customActions":{"close":{"event":"CLOSED"}}}`)
	run(t, true, "g")
	write(t, spec, `{"name":"client","fields":{}}`)
	run(t, true, "g")
	run(t, false, "doctor")
	if err := os.Remove("internal/modules/client/action_close.go"); err != nil {
		t.Fatal(err)
	}
	run(t, true, "doctor")
	if err := os.Remove(spec); err != nil {
		t.Fatal(err)
	}
	run(t, true, "g")
	run(t, false, "doctor")
}

func TestInvalidSpecCombinations(t *testing.T) {
	startProject(t)
	run(t, true, "m", "asset")
	path := "internal/modules/asset/asset.spec.json"
	for _, spec := range []string{
		`"fields":{"owner":{"type":"ref","to":"asset","parent":true}}`,
		`"fields":{"code":{"immutable":true}},"customActions":{"run":{"set":{"code":"now"},"event":"RAN"}}`,
		`"fields":{},"customActions":{"run":{"name":"createAsset","event":"RAN"}}`,
		`"fields":{},"customActions":{"run":{"permission":"  ","event":"RAN"}}`,
		`"fields":{"x":{"type":"ref","to":"asset","check":false,"within":"x"}}`,
		`"fields":{},"customActions":{"run":{"target":"query","transaction":false}}`,
		`"fields":{},"customActions":{"run":{"event":"CREATED"}}`,
		`"fields":{"name":"string!"},"actions":["unknown"]`,
	} {
		write(t, path, `{"name":"asset",`+spec+`}`)
		if err := Run([]string{"generate"}, io.Discard); err == nil {
			t.Errorf("accepted %s", spec)
		}
	}
}

func TestAuthoredModuleGuideAndTests(t *testing.T) {
	startProject(t)
	run(t, true, "m", "client", "-f", "name:string!")
	for _, file := range []string{"README.md", "hooks_test.go"} {
		path := "internal/modules/client/" + file
		original := read(t, path)
		if file == "hooks_test.go" && !strings.Contains(original, "func Test") {
			t.Fatal("missing example test")
		}
		edited := original + "\n// project notes\n"
		write(t, path, edited)
		run(t, true, "g")
		run(t, true, "upgrade", "--allow-dirty")
		if read(t, path) != edited {
			t.Errorf("lost edits to %s", file)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		run(t, false, "doctor")
		run(t, true, "g")
	}
}
