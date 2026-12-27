package scaffold

import (
	"os/exec"
	"testing"
)

func TestGeneratedWorker(t *testing.T) {
	startProject(t)
	run(t, true, "upgrade", "--allow-dirty")
	c := exec.Command("go", "test", "./internal/store", "./internal/jobs")
	if b, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(b))
	}
}

func TestGeneratedDispatcher(t *testing.T) {
	startProject(t)
	run(t, true, "m", "notice")
	write(t, "internal/modules/notice/delivery_test.go", `package module
import (
 "testing"
 "kimepop.local/inventory/internal/dispatch"
 "kimepop.local/inventory/internal/jobs"
)
func TestNoUnconfiguredDelivery(t *testing.T){
 if _,_,err:=(jobs.Service{}).Claim(t.Context());err==nil{t.Fatal("unconfigured worker")}
 if _,err:=(dispatch.Publisher{}).Gateway("https://example.invalid","east","email")(t.Context(),dispatch.Notice{});err==nil{t.Fatal("unconfigured sender")}
}
`)
	run(t, true, "g")
	c := exec.Command("go", "test", "./internal/modules/notice")
	if data, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(data))
	}
}

func TestGeneratedAnalytics(t *testing.T) {
	startProject(t)
	run(t, true, "m", "sales")
	write(t, "internal/modules/sales/analytics_test.go", `package module
import (
 "testing"
 "kimepop.local/inventory/internal/analytics"
)
func TestRestrictedReport(t *testing.T){
 if _,err:=(analytics.Report{}).Export(analytics.Access{},nil,analytics.Parameters{},"csv");err==nil{t.Fatal("unconfigured report")}
}
`)
	run(t, true, "g")
	c := exec.Command("go", "test", "./internal/modules/sales")
	if data, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(data))
	}
}
