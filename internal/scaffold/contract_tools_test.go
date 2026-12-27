package scaffold

import (
	"encoding/json"
	"os"
	"os/exec"
	"strings"
	"testing"
)

const typedAPI = `{"openapi":"3.1.0","info":{"title":"Tickets","version":"1.0.0"},"security":[{"access":[]}],"components":{"securitySchemes":{"access":{"type":"http","scheme":"bearer"}}},"paths":{"/tickets/{id}":{"post":{"operationId":"submit","x-permission":"ticket:submit","parameters":[{"name":"id","in":"path","required":true,"schema":{"type":"string","minLength":2}},{"name":"count","in":"query","schema":{"type":"integer","minimum":1}}],"requestBody":{"required":true,"content":{"application/json":{"schema":{"$ref":"types.json#/$defs/Input"},"example":{"name":"test"}}}},"responses":{"201":{"description":"created","content":{"application/json":{"schema":{"$ref":"types.json#/$defs/Output"},"example":{"id":4}}}},"400":{"description":"bad","content":{"application/json":{"schema":{"type":"object","properties":{"message":{"type":"string"}},"required":["message"]}}}}}}}}}`
const typedShapes = `{"$defs":{"Input":{"type":"object","additionalProperties":false,"required":["name"],"properties":{"name":{"type":"string","minLength":3,"pattern":"^[a-z]+$"},"tags":{"type":"array","items":{"type":"string","enum":["a","b"]}}}},"Output":{"type":"object","properties":{"id":{"type":"integer","minimum":1}},"required":["id"]}}}`
const typedAsync = `{"asyncapi":"2.6.0","info":{"title":"history","version":"1.0.0"},"channels":{"tickets.v1":{"publish":{"operationId":"submitted","message":{"payload":{"$ref":"types.json#/$defs/Output"}}}}}}`

func TestContractTools(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "types.json", typedShapes)
	write(t, "a.json", typedAPI)
	write(t, "b.json", strings.ReplaceAll(strings.ReplaceAll(typedAPI, "tickets", "notes"), "submit", "fileNote"))
	write(t, "events.json", typedAsync)
	for _, data := range []string{typedShapes, typedAPI, typedAsync} {
		if !json.Valid([]byte(data)) {
			t.Fatal("invalid fixture")
		}
	}
	run(t, true, "contract", "generate", "a.json", "typed", "--dry-run")
	if _, err := os.Stat("typed"); !os.IsNotExist(err) {
		t.Fatal("preview wrote files")
	}
	run(t, true, "contract", "generate", "a.json", "typed")
	run(t, false, "contract", "generate", "a.json", "typed")
	run(t, true, "contract", "generate", "events.json", "events")
	mustContain(t, read(t, "typed/contracts_gen.go"), "SubmitRequest", "SubmitResponse", "SubmitError400", "SubmitHandler", "SubmitPort", "SubmitMock", "ticket:submit", "bearer")
	mustContain(t, read(t, "events/contracts_gen.go"), "SubmittedEvent", "SubmittedProducer", "SubmittedConsumer", "tickets.v1")
	mustContain(t, read(t, "typed/fixtures.json"), "test", "201")
	merged := run(t, true, "contract", "merge", "a.json", "b.json")
	if !json.Valid([]byte(merged)) {
		t.Fatal(merged)
	}
	mustContain(t, merged, "/tickets/{id}", "/notes/{id}")
	if strings.Contains(merged, "types.json") {
		t.Fatal("external reference remains")
	}
	run(t, false, "contract", "merge", "a.json", "a.json")
	write(t, "merged.json", merged)
	run(t, true, "contract", "diff", "a.json", "merged.json")
	run(t, false, "contract", "diff", "merged.json", "a.json")
	run(t, true, "contract", "diff", "events.json", "events.json")
	write(t, "alt.json", strings.Replace(typedAsync, "Output", "Input", 1))
	run(t, false, "contract", "diff", "events.json", "alt.json")
	write(t, "go.mod", "module local.test/contracts\n\ngo 1.26.0\n")
	write(t, "typed/user_test.go", `package contracts
import("testing";"net/http/httptest";"strings";"context")
func TestGenerated(t *testing.T){
 for _,raw:=range []string{`+"`"+`{"name":"ok"}`+"`"+`,`+"`"+`{"name":"TEST"}`+"`"+`,`+"`"+`{"name":"valid","tags":["x"]}`+"`"+`,`+"`"+`{"name":"valid","Name":"other"}`+"`"+`,`+"`"+`{"name":"valid","extra":1}`+"`"+`,`+"`"+`{"name":"valid","name":"other"}`+"`"+`,`+"`"+`{}`+"`"+`}{
 if _,err:=DecodeSubmitRequest([]byte(raw));err==nil{t.Fatal(raw)}
 }
 if _,err:=DecodeSubmitResponse([]byte(`+"`"+`{"id":0}`+"`"+`));err==nil{t.Fatal("invalid response")}
 if _,err:=DecodeSubmitResponse([]byte(`+"`"+`{"id":3}`+"`"+`));err!=nil{t.Fatal(err)}
 r:=httptest.NewRequest("POST","/tickets/id?count=4",strings.NewReader("{}"))
 r.SetPathValue("id","id")
 if err:=ValidateSubmitParameters(r);err!=nil{t.Fatal(err)}
 for _,q:=range []string{"count=0","count=1&count=2","count=bad"}{r.URL.RawQuery=q;if ValidateSubmitParameters(r)==nil{t.Fatal("bad query")}}
 r.URL.RawQuery="";r.SetPathValue("id","x");if ValidateSubmitParameters(r)==nil{t.Fatal("bad path")}
 var port SubmitPort=SubmitMock(func(ctx context.Context,in SubmitRequest)(SubmitResponse,error){return DecodeSubmitResponse([]byte(`+"`"+`{"id":4}`+"`"+`))})
 in,err:=DecodeSubmitRequest([]byte(`+"`"+`{"name":"test","tags":["a"]}`+"`"+`));if err!=nil{t.Fatal(err)}
 if _,err=port.Submit(t.Context(),in);err!=nil{t.Fatal(err)}
}`)
	write(t, "events/user_test.go", `package contracts
import "testing"
func TestPayload(t *testing.T){
 if _,err:=DecodeSubmittedEvent([]byte("{}"));err==nil{t.Fatal("invalid event")}
 if _,err:=DecodeSubmittedEvent([]byte(`+"`"+`{"id":23}`+"`"+`));err!=nil{t.Fatal(err)}
}`)
	if out, err := exec.Command("go", "test", "./...").CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
}

func TestContractFailures(t *testing.T) {
	t.Chdir(t.TempDir())
	write(t, "types.json", typedShapes)
	for _, bad := range []string{
		strings.Replace(typedAPI, "types.json", "../types.json", 1),
		strings.Replace(typedAPI, "types.json", "https://example.invalid/types.json", 1),
		strings.Replace(typedAPI, "Input", "Missing", 1),
		strings.Replace(typedAPI, "bearer", "unknown", 1),
		strings.Replace(typedAPI, "path", "headers", 1),
		strings.Replace(typedAPI, "types.json#/$defs/Input", "loop.json", 1),
		strings.Replace(typedAPI, "minLength", "unsupportedKeyword", 1),
		strings.Replace(typedAPI, "3.1.0", "4.1.0", 1),
	} {
		write(t, "loop.json", `{"$ref":"loop.json"}`)
		write(t, "bad.json", bad)
		run(t, false, "contract", "generate", "bad.json", "out")
		if _, err := os.Stat("out"); !os.IsNotExist(err) {
			t.Fatal("published invalid contract")
		}
	}
}
