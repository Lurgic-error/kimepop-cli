package scaffold

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

func TestGeneratedProtocols(t *testing.T) {
	startProject(t)
	run(t, true, "m", "product")
	for _, name := range []string{"records.proto", "schema.graphql", "transport_gen.go", "go.mod", "go.sum"} {
		if _, err := os.Stat("protocols/" + name); err != nil {
			t.Fatal(err)
		}
	}
	write(t, "protocols/acceptance_test.go", `package protocols
import(
 "context"
 "net"
 "net/http"
 "net/http/httptest"
 "strings"
 "testing"
 "time"
 "google.golang.org/grpc"
 "google.golang.org/grpc/test/bufconn"
 "google.golang.org/grpc/credentials/insecure"
 "google.golang.org/protobuf/types/known/structpb"
)
type example struct{Calls int}
func(s *example)Load(ctx context.Context,module string,ids []string)([]string,error){
 s.Calls++
 if module!="product"{panic("unknown")}
 return ids,nil
}
func(s *example)Watch(ctx context.Context,module,id string)(<-chan string,error){
 updates:=make(chan string,1);updates<-"change";close(updates)
 return updates,nil
}
func TestContract(t *testing.T){
 ctx,cancel:=context.WithTimeout(t.Context(),5*time.Second);defer cancel()
 listener:=bufconn.Listen(1<<20)
 backend:=&example{}
 server:=grpc.NewServer()
 Register(server,backend)
 go server.Serve(listener)
 defer server.Stop()
 conn,err:=grpc.NewClient("passthrough:///local",grpc.WithTransportCredentials(insecure.NewCredentials()),grpc.WithContextDialer(func(context.Context,string)(net.Conn,error){return listener.Dial()}))
 if err!=nil{t.Fatal(err)}
 defer conn.Close()
 api:=NewClient(conn)
 request,_:=structpb.NewStruct(map[string]any{"module":"product","id":"item"})
 if r,err:=api.Read(ctx,request);err!=nil||r.GetValue()!="item"{t.Fatal(r,err)}
 stream,err:=api.Watch(ctx,request)
 if err!=nil{t.Fatal(err)}
 if update,err:=stream.Recv();err!=nil||update.GetValue()!="change"{t.Fatal(err)}
 if _,err=api.Read(ctx,&structpb.Struct{});err==nil{t.Fatal("invalid")}
 w:=httptest.NewRecorder()
 Gateway(api,func(r *http.Request)(context.Context,error){return r.Context(),nil}).ServeHTTP(w,httptest.NewRequest("GET","/records/product/item",nil))
 if w.Code!=200||!strings.Contains(w.Body.String(),"item"){t.Fatal(w.Code)}
 graph,err:=Graph(backend)
 if err!=nil{t.Fatal(err)}
 before:=backend.Calls
 result:=graph.Query(ctx,"{ records(module: \"product\", ids: [\"a\",\"a\",\"b\"]) }")
 if len(result.Errors)>0||backend.Calls!=before+1{t.Fatal(result.Errors)}
 if r:=graph.Query(ctx,"{ "+strings.Repeat("records(module: \"product\", ids: [\"a\"]) ",100)+" }");len(r.Errors)==0||backend.Calls!=before+1{t.Fatal("complexity")}
 sub:=graph.Subscribe(ctx,"subscription { change(module: \"product\", id: \"a\") }")
 select{case event:=<-sub:if event==nil||len(event.Errors)>0||event.Data.(map[string]any)["change"]!="change"{t.Fatal(event)}
 case <-ctx.Done():t.Fatal("timeout")}
}
`)
	run(t, true, "g")
	cmd := exec.Command("go", "test", "-mod=readonly", "-race", "-count=1", "./...")
	cmd.Dir = "protocols"
	cmd.Env = append(os.Environ(), "GOWORK=off")
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatal(err, strings.TrimSpace(string(b)))
	}
}
