package scaffold

import (
	"os/exec"
	"testing"
)

func TestGeneratedBlob(t *testing.T) {
	startProject(t)
	run(t, true, "m", "recording")
	run(t, true, "upgrade", "--allow-dirty")
	write(t, "internal/modules/recording/blob_test.go", `package module
import (
 "testing"
 "kimepop.local/inventory/internal/blob"
)
func TestStorage(t *testing.T){
 if _,err:=blob.Open(blob.Config{});err==nil{t.Fatal("unconfigured vault")}
}
`)
	run(t, true, "g")
	run(t, true, "doctor")
	c := exec.Command("go", "test", "./internal/modules/recording", "./internal/blob")
	if data, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(data))
	}
}

func TestGeneratedDocuments(t *testing.T) {
	startProject(t)
	run(t, true, "m", "invoice")
	write(t, "internal/modules/invoice/proof_test.go", `package module
import(
 "testing"
 "kimepop.local/inventory/internal/documents"
)
func TestInvoice(t *testing.T){
 x:=documents.Template{Kind:"invoice",Version:1,Name:"test",Title:"Invoice"}
 b,err:=x.Render(documents.Operator{ID:"alice",Tenant:"east",Grants:[]string{"generate"}},"east","pdf",documents.Input{Number:"X-1"})
 if err!=nil||len(b)<100{t.Fatal("invalid invoice",err)}
}
`)
	run(t, true, "upgrade", "--allow-dirty")
	run(t, true, "g")
	run(t, true, "doctor")
	c := exec.Command("go", "test", "./internal/modules/invoice")
	if data, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(data))
	}
}
