package scaffold

import (
	"os"
	"os/exec"
	"testing"
)

func TestGoSDK(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket", "--fields", "title:string!")
	run(t, true, "sdk", "--dry-run")
	if _, err := os.Stat("sdk/client_gen.go"); !os.IsNotExist(err) {
		t.Fatal("preview wrote SDK")
	}
	run(t, true, "sdk")
	mustContain(t, read(t, "sdk/client_gen.go"), "CallFindTicket", "CallCreateTicket", "/api/v1/tickets")
	write(t, "sdk/client_test.go", `package sdk
import (
 "testing";"net/http";"net/http/httptest";"net/url";"sync/atomic"
)
func TestCall(t *testing.T){
 var hits atomic.Int32
 srv:=httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
 hits.Add(1)
 if r.URL.Path!="/api/v1/tickets/sample id"||r.URL.Query().Get("label")!="a&b"||r.Header.Get("If-Match")!="etag"||r.Header.Get("Authorization")!="Bearer synthetic"{t.Error("bad request")}
 w.Header().Set("Location","/leak")
 w.WriteHeader(307)
 }))
 defer srv.Close()
 c:=Client{BaseURL:srv.URL,HTTP:srv.Client()}
 arg:=Request{Path:map[string]string{"ticketId":"sample id"},Query:url.Values{"label":{"a&b"}},Header:http.Header{"If-Match":{"etag"},"Authorization":{"Bearer synthetic"}}}
 response,err:=c.CallFindTicket(t.Context(),arg);if err!=nil{t.Fatal(err)}
 response.Body.Close()
 if response.StatusCode!=307{t.Fatal("redirect followed")}
 for _,v:=range []string{"","..","a/b","%2f","a\\b"}{arg.Path["ticketId"]=v;if _,err:=c.CallFindTicket(t.Context(),arg);err==nil{t.Fatal("unsafe identifier")}}
 arg.Path["ticketId"]="sample"
 c.BaseURL="http://example.invalid"
 if _,err:=c.CallFindTicket(t.Context(),arg);err==nil||hits.Load()!=1{t.Fatal("insecure target accepted")}
}`)
	run(t, true, "sdk")
	if data, err := exec.Command("go", "test", "./sdk").CombinedOutput(); err != nil {
		t.Fatal(err, string(data))
	}
	t.Chdir(t.TempDir())
	write(t, "services.json", workspaceFixture)
	write(t, "rates.json", apiFixture)
	run(t, true, "workspace", "services.json", "tree")
	mustContain(t, read(t, "tree/services/rates/sdk/client_gen.go"), "CallPrice", "/v1/rates/{id}")
}
