package scaffold

import (
	"os/exec"
	"testing"
)

func TestGeneratedProcessManager(t *testing.T) {
	startProject(t)
	run(t, true, "m", "orders")
	write(t, "internal/modules/orders/sagas_test.go", `package module
import(
 "testing"
 "time"
 "kimepop.local/inventory/internal/integration"
 "kimepop.local/inventory/internal/store"
)
func TestProcess(t *testing.T){
 p,err:=integration.Begin("east","sale","event",[]integration.Step{{Do:"reserve",Undo:"cancel",Attempts:2,Timeout:time.Minute}},time.Now())
 if err!=nil||p.Pending().Name!="reserve"{t.Fatal(err)}
 if (store.ProcessRepository{}).Save(t.Context(),&p)==nil{t.Fatal("missing db")}
}
`)
	run(t, true, "g")
	c := exec.Command("go", "test", "./internal/modules/orders")
	if out, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
}
