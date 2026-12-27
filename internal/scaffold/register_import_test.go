package scaffold

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

const registerAPI = `{"openapi":"3.0.3","components":{"securitySchemes":{"staff":{"type":"http","scheme":"bearer"}}},"paths":{"/tickets":{"get":{"security":[{"staff":[]}],"operationId":"T1_list","x-permission":"view","parameters":[{"in":"query","name":"max","schema":{"type":"integer","minimum":1,"default":5}}],"responses":{"200":{"content":{"application/json":{"schema":{"type":"string","format":"uuid"}}}}}}}}}`

func registerFixture(t *testing.T) {
	t.Helper()
	t.Chdir(t.TempDir())
	for _, d := range []string{"registers", "services/helpdesk", "contracts", "inputs"} {
		if err := os.MkdirAll(d, 0755); err != nil {
			t.Fatal(err)
		}
	}
	write(t, "registers/Services.csv", "\ufeffService,Runtime,Database,Workflows,Routes\nhelpdesk,Go,tickets,T1,1\nscore,Python,Stateless,,0\n")
	write(t, "registers/Ownership.csv", "ID,Service,Database,Title\nT1,helpdesk,tickets,Ticket\n")
	write(t, "registers/Routes.csv", "Operation,Method,Path,Permission,Authentication,IfMatch,Service\nT1_list,GET,/tickets,view,staff,False,helpdesk\n")
	write(t, "services/helpdesk/openapi.json", registerAPI)
	write(t, "contracts/internal.json", `{"openapi":"3.0.3","paths":{"/score":{"post":{"operationId":"rate","x-owner":"score","responses":{"200":{}}}}}}`)
	write(t, "inputs/Fields.csv", "Workflow,Table,Column,BodyPath,Required,Class\nT1,ticket,title,title,True,internal\n")
	write(t, "inputs/policy.json", `{"T1":{"rights":{"Reader":["view"]}}}`)
}
func TestRegisterImport(t *testing.T) {
	registerFixture(t)
	run(t, true, "workspace", "import", ".", "spec", "--dry-run")
	if _, err := os.Stat("spec"); !os.IsNotExist(err) {
		t.Fatal("published preview")
	}
	run(t, true, "workspace", "import", ".", "spec")
	run(t, false, "workspace", "import", ".", "spec")
	mustContain(t, read(t, "spec/workspace.json"), "strict", "external", "T1")
	run(t, true, "workspace", "spec/workspace.json", "out")
	mustContain(t, read(t, "out/services/helpdesk/service.json"), "Reader", "title")
	mustContain(t, read(t, "out/services/score/operations.json"), "rate", "private")
	if strings.Contains(read(t, "out/routes.json"), "rate") {
		t.Error("exposed internal route")
	}
	mustContain(t, read(t, "out/services/helpdesk/internal/adapters/clientapi/contracts_gen.go"), "T1_listRequest")
}
func TestRegisterDrift(t *testing.T) {
	for _, tc := range [][3]string{
		{"registers/Services.csv", "helpdesk", "../outside"},
		{"registers/Ownership.csv", "helpdesk", "other"},
		{"registers/Ownership.csv", "T1,helpdesk", "T1,helpdesk,tickets,Other\nT1,helpdesk"},
		{"registers/Routes.csv", "view", "edit"},
		{"registers/Routes.csv", "staff", "anonymous"},
		{"registers/Routes.csv", "False", "True"},
		{"registers/Routes.csv", "/tickets", "/other"},
		{"contracts/internal.json", "score\"", "absent\""},
		{"inputs/Fields.csv", "T1", "T2"},
		{"inputs/policy.json", "T1", "T2"},
	} {
		t.Run(tc[0]+tc[1], func(t *testing.T) {
			registerFixture(t)
			write(t, tc[0], strings.ReplaceAll(read(t, tc[0]), tc[1], tc[2]))
			run(t, false, "workspace", "import", ".", "spec")
			if _, err := os.Stat("spec"); !os.IsNotExist(err) {
				t.Fatal("published invalid workspace")
			}
		})
	}
}
func TestStrictWorkspaceLayers(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "in.json", `{"services":[{"name":"tickets","architecture":"strict","owns":["T1"],"openapi":"api.json"}]}`)
	write(t, "api.json", registerAPI)
	run(t, true, "workspace", "in.json", "out")
	t.Chdir("out/services/tickets")
	t.Setenv("GOWORK", "off")
	mustContain(t, read(t, "internal/domain/ownership_gen.go"), "T1")
	mustContain(t, read(t, "internal/application/ports/providers_gen.go"), "Authorization")
	if _, err := os.Stat("internal/application/service.go"); !os.IsNotExist(err) {
		t.Fatal("framework inside use cases")
	}
	if b, err := exec.Command("go", "test", "./...").CombinedOutput(); err != nil {
		t.Fatalf("%v %.1800s", err, b)
	}
	write(t, "internal/domain/bad.go", "package domain\nimport _ \"net/http\"\n")
	if b, err := exec.Command("go", "test", "-run", "TestArchitecture", ".").CombinedOutput(); err == nil || !strings.Contains(string(b), "net/http") {
		t.Fatalf("forbidden adapter was not detected: %.600s", b)
	}
}

// A project can opt in during a reviewed sync without losing a custom
// public adapter. Exercise its generated validator over a real local socket.
func TestStrictWorkspaceUpgrade(t *testing.T) {
	t.Chdir(t.TempDir())
	t.Setenv("GOWORK", "off")
	const spec = `{"services":[{"name":"directory","anonymous":["T1_list"],"openapi":"api.json","owns":["listing"]}]}`
	api := strings.NewReplacer(`[{"staff":[]}]`, `[]`, `"view"`, `"public"`).Replace(registerAPI)
	write(t, "api.json", api)
	write(t, "in.json", spec)
	run(t, true, "workspace", "in.json", "tree")
	const service = "tree/services/directory/"
	const adapter = service + "public_handlers.go"
	body := strings.Replace(read(t, adapter), "return map[string]http.Handler{}", `return map[string]http.Handler{"T1_list":http.HandlerFunc(list)}`, 1)
	write(t, adapter, body)
	write(t, service+"list.go", `package main
 import ("net/http"; api "kimepop.local/directory/internal/adapters/clientapi")
 func list(w http.ResponseWriter,r *http.Request){
 if api.ValidateT1_listParameters(r)!=nil{w.WriteHeader(400);return}
 w.WriteHeader(200)
 }`)
	write(t, service+"list_test.go", `package main
 import("testing";"net/http";"net/http/httptest";"kimepop.local/directory/internal/core";"kimepop.local/directory/internal/domain")
 func TestLocal(t *testing.T) {
 if !domain.WorkflowID("listing").Owns()||domain.WorkflowID("other").Owns(){t.Fatal("owner mismatch")}
 srv:=httptest.NewServer(contractRouter(nil,core.Auth{},http.NotFoundHandler()));defer srv.Close()
 for path,want:=range map[string]int{"/tickets":200,"/tickets?max=1":200,"/tickets?max=0":400,"/tickets?max=2&max=4":400,"/other":404}{
 res,err:=srv.Client().Get(srv.URL+path)
 if err!=nil{t.Fatal(err)}
 res.Body.Close()
 if res.StatusCode!=want{t.Fatal(path,res.StatusCode)}
 }
 }`)
	write(t, "in.json", strings.Replace(spec, `"owns"`, `"architecture":"strict","owns"`, 1))
	preview := run(t, true, "workspace", "sync", "in.json", "tree", "--dry-run")
	_, digest, ok := strings.Cut(preview, "--approve ")
	if !ok {
		t.Fatal("missing review")
	}
	run(t, true, "workspace", "sync", "in.json", "tree", "--approve", strings.Fields(digest)[0])
	if read(t, adapter) != body {
		t.Fatal("changed adapter")
	}
	cmd := exec.Command("go", "test", "-count=1", "-run", "^Test(Local|Architecture.*)$", ".")
	cmd.Dir = service
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %.1000s", err, b)
	}
}

func TestRegisterStorageAndBroker(t *testing.T) {
	registerFixture(t)
	write(t, "inputs/Fields.csv", `Workflow,Table,Column,BodyPath,Required,Class,DDL
T1,app.ticket,reference,reference,True,internal,uuid REFERENCES company NOT NULL
T1,app.ticket_line,cost,lines[].cost,True,restricted,"numeric(24,8) NOT NULL CHECK (""cost"">=0)"
`)
	write(t, "registers/Data.csv", "Table,Service,Workflow\nticket,helpdesk,T1\nticket_line,helpdesk,T1\n")
	for _, tc := range [][3]string{
		{"inputs/Fields.csv", "uuid REFERENCES company", "uuid; DROP TABLE users; --"},
		{"inputs/Fields.csv", "uuid REFERENCES company NOT NULL", "uuid"},
		{"inputs/Fields.csv", "app.ticket,", "app.bad;sql,"},
		{"registers/Data.csv", "ticket_line,helpdesk", "ticket_line,other"},
	} {
		before := read(t, tc[0])
		write(t, tc[0], strings.Replace(before, tc[1], tc[2], 1))
		run(t, false, "workspace", "import", ".", "spec", "--dry-run")
		write(t, tc[0], before)
	}
	write(t, "registers/Broker-ACL.csv", "Subject,Publisher,Subscriber,Payload\nextra.v1,helpdesk,score,referral\n")
	run(t, false, "workspace", "import", ".", "spec", "--dry-run")
	write(t, "registers/Broker-ACL.csv", "Subject,Publisher,Subscriber,Payload\n")
	run(t, true, "workspace", "import", ".", "spec")
	run(t, true, "workspace", "spec/workspace.json", "out")
	ddl := read(t, "out/services/helpdesk/db/proposals/initial.sql")
	mustContain(t, ddl, `"reference" uuid NOT NULL`, `"cost" numeric(24,8) NOT NULL CHECK ("cost">=0)`, `REFERENCES "ticket"`, `"kp_position"`)
	if strings.Contains(ddl, "company") {
		t.Error("cross-service reference in proposal")
	}
}
