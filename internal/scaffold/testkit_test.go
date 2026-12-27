package scaffold

import (
	"encoding/json"
	"os"
	"os/exec"
	"strings"
	"testing"
)

func TestGeneratedTestKit(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket")
	const file = "internal/modules/ticket/ticket.spec.json"
	write(t, file, `{"name":"ticket","statuses":["draft","review","done"],"transitions":{"draft":["review"],"review":["done"]},"initialStatus":"draft","idempotencySeconds":300,"fields":{"title":"string!","secret":{"type":"string","classification":"confidential","readPermission":"ticket:see","writePermission":"ticket:edit","mask":"last4"}}}`)
	run(t, true, "g")
	run(t, true, "testkit", "--dry-run")
	if _, err := os.Stat("testing"); !os.IsNotExist(err) {
		t.Fatal("wrote preview")
	}
	run(t, true, "testkit")
	run(t, true, "testkit")
	for _, path := range []string{"testing/postman.json", "testing/bruno/bruno.json"} {
		if raw := read(t, path); !json.Valid([]byte(raw)) {
			t.Fatal("invalid collection", path)
		}
	}
	mustContain(t, read(t, "testing/postman.json"), "{{baseURL}}", "findTicket", "ticketId", "ticket:read")
	mustContain(t, read(t, "testing/bruno/findTicket.bru"), "{{baseURL}}", "ticketId")
	mustContain(t, read(t, "testing/k6.js"), "stress", "soak", "load", "thresholds", "http_req_duration", "/ready")
	for _, path := range []string{"testing/self-hosted.sh", "testing/mutate.sh"} {
		if err := exec.Command("sh", "-n", path).Run(); err != nil {
			t.Fatal(err)
		}
	}
	c := exec.Command("go", "test", "-v", "-race", "./internal/application", "./internal/modules")
	out, err := c.CombinedOutput()
	if err != nil {
		t.Fatal(err, string(out))
	}
	mustContain(t, string(out), "PASS: TestGeneratedAccess", "PASS: TestGeneratedWorkflow", "PASS: TestGeneratedReceipts", "PASS: TestGeneratedScope", "PASS: TestTagProperties", "PASS: FuzzStrictJSON")
	before := read(t, "internal/application/permissions.go")
	c = exec.Command("sh", "testing/mutate.sh")
	if data, err := c.CombinedOutput(); err != nil || !strings.Contains(string(data), "mutation detected") {
		t.Fatal(err, string(data))
	}
	if before != read(t, "internal/application/permissions.go") {
		t.Fatal("modified user source")
	}
	write(t, "testing/k6.js", "// custom\n")
	run(t, false, "testkit")
	if read(t, "testing/k6.js") != "// custom\n" {
		t.Fatal("overwrote custom test")
	}
}

func TestContainerKit(t *testing.T) {
	startProject(t)
	run(t, true, "m", "asset")
	run(t, true, "testkit")
	mustContain(t, read(t, "testing/containers/go.mod"), "github.com/testcontainers/testcontainers-go")
	mustContain(t, read(t, "testing/containers/restore_test.go"), "GenericContainer", "Terminate", "postgres:17", "pg_isready", "pg_dump", "pg_restore", "SELECT")
	mustContain(t, read(t, "testing/k6.js"), "SOAK_DURATION", "30m", "KIMEPOP_P95", "load", "stress")
	mustContain(t, read(t, "testing/self-hosted.sh"), "KIMEPOP_TEST_REPORT", "go test", "go vet", "go mod verify", "kimepop-go doctor")
}

func TestIAMTestKit(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam")
	run(t, true, "testkit")
	c := exec.Command("go", "test", "-run", "^TestGeneratedAccess$", "./internal/application")
	if b, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(b))
	}
}

func TestConsumerContract(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket", "--fields", "title:string!")
	run(t, true, "sdk")
	write(t, "sdk/consumer_test.go", `package sdk_test
import(
 "testing"
 "net/http/httptest"
 "net/http"
 "encoding/json"
 "strings"
 "kimepop.local/inventory/internal/modules"
 "kimepop.local/inventory/internal/core"
 "kimepop.local/inventory/internal/store"
 "kimepop.local/inventory/sdk"
)
func TestTicketClient(t *testing.T){
 db,err:=store.Open(t.Context(),"sqlite",":memory:",modules.All)
 if err!=nil{t.Fatal(err)}
 defer db.Close()
 service:=httptest.NewTLSServer(core.Handler(db,modules.All,core.Auth{Dev:true},modules.OpenAPI))
 defer service.Close()
 client:=sdk.Client{HTTP:service.Client(),BaseURL:service.URL}
 response,err:=client.CallCreateTicket(t.Context(),sdk.Request{Body:strings.NewReader("{\"title\":\"sample\"}"),Header:http.Header{"Content-Type":{"application/json"}}})
 if err!=nil{t.Fatal(err)}
 defer response.Body.Close()
 var contract struct{Success bool;Data struct{TicketID,Title string;Version int}}
 if response.StatusCode!=201||json.NewDecoder(response.Body).Decode(&contract)!=nil||!contract.Success||contract.Data.TicketID==""||contract.Data.Title!="sample"||contract.Data.Version!=1{t.Fatal("consumer create contract changed")}
 single,err:=client.CallFindTicket(t.Context(),sdk.Request{Path:map[string]string{"ticketId":contract.Data.TicketID}})
 if err!=nil{t.Fatal(err)}
 defer single.Body.Close()
 if single.StatusCode!=200||single.Header.Get("ETag")==""{t.Fatal("consumer lookup contract changed")}
}
`)
	c := exec.Command("go", "test", "./sdk")
	out, err := c.CombinedOutput()
	if err != nil {
		t.Fatal(err, string(out))
	}
}

func TestTestKitDependencyLock(t *testing.T) {
	startProject(t)
	run(t, true, "testkit")
	const dir = "testing/containers/"
	mod := read(t, dir+"go.mod")
	mustContain(t, mod, "// indirect", "module kimepop.local/inventory/testing/containers")
	sum := read(t, dir+"go.sum")
	mustContain(t, sum, "github.com/testcontainers/testcontainers-go v0.40.0 h1:")
	mustContain(t, read(t, dir+"restore_test.go"), "postgres:17@sha256:")
	write(t, dir+"go.mod", mod+"\n// owned\n")
	write(t, dir+"go.sum", sum+"\n")
	run(t, true, "testkit")
	if read(t, dir+"go.mod") != mod+"\n// owned\n" || read(t, dir+"go.sum") != sum+"\n" {
		t.Fatal("overwrote project dependency lock")
	}
}
