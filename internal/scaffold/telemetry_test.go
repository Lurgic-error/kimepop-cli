package scaffold

import (
	"encoding/json"
	"go.yaml.in/yaml/v3"
	"os/exec"
	"strings"
	"testing"
)

func TestGeneratedObservation(t *testing.T) {
	startProject(t)
	run(t, true, "m", "item")
	write(t, "observe_test.go", `package main
import(
 "bytes"
 "context"
 "net/http/httptest"
 "path/filepath"
 "testing"
 "time"

 "kimepop.local/inventory/internal/core"
 "kimepop.local/inventory/internal/jobs"
 "kimepop.local/inventory/internal/modules"
 "kimepop.local/inventory/internal/store"
 "kimepop.local/inventory/internal/telemetry"
)
func TestObservation(t *testing.T){
 ctx:=t.Context()
 var b bytes.Buffer
 monitor,err:=telemetry.New(telemetry.Config{Service:"inventory",SamplePercent:100,Level:"info",Log:&b})
 if err!=nil{t.Fatal(err)}
 db,err:=store.Open(ctx,"sqlite",filepath.Join(t.TempDir(),"data.db"),modules.All)
 if err!=nil{t.Fatal(err)}
 defer db.Close()
 handler:=monitor.HTTP("request",core.Handler(db,modules.All,core.Auth{Dev:true},nil))
 w:=httptest.NewRecorder()
 handler.ServeHTTP(w,httptest.NewRequest("GET","/api/v1/items",nil))
 if w.Code!=200{t.Fatal(w.Code)}
 if err=store.InstallJobs(ctx,db.DB);err!=nil{t.Fatal(err)}
 q:=jobs.Service{Tenant:"west",Limit:1,Repo:store.JobRepository{DB:db}}
 if err=q.Schedule(ctx,jobs.Spec{ID:"job",Kind:"refresh",At:time.Now(),Timeout:time.Minute,Tries:1});err!=nil{t.Fatal(err)}
 if err=q.Run(monitor.Attach(ctx),func(context.Context,jobs.Lease)error{return nil});err!=nil{t.Fatal(err)}
 for _,kind:=range []string{"usecase","database","http","worker"}{
 if !bytes.Contains(b.Bytes(),[]byte(kind)){t.Error("missing",kind)}
 }
}
`)
	run(t, true, "g")
	if !strings.Contains(read(t, "main.go"), "KIMEPOP_TELEMETRY") {
		t.Error("missing telemetry wiring")
	}
	c := exec.Command("go", "test", "-run", "^TestObservation$", ".")
	if out, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
}

func TestGeneratedMonitoring(t *testing.T) {
	startProject(t)
	run(t, true, "m", "article")
	var dashboard struct {
		Panels []struct{ Targets []struct{ Expr string } }
	}
	if err := json.Unmarshal([]byte(read(t, "monitoring/dashboard.json")), &dashboard); err != nil {
		t.Fatal(err)
	}
	expressions := map[string]bool{}
	for _, p := range dashboard.Panels {
		if len(p.Targets) == 0 || p.Targets[0].Expr == "" {
			t.Fatal("empty panel")
		}
		expressions[p.Targets[0].Expr] = true
	}
	if len(expressions) < 5 {
		t.Fatal("duplicate or missing panels")
	}
	var alerts struct {
		Groups []struct {
			Rules []struct{ Alert, Expr, For string }
		}
	}
	if err := yaml.Unmarshal([]byte(read(t, "monitoring/alerts.yaml")), &alerts); err != nil {
		t.Fatal(err)
	}
	if len(alerts.Groups) != 1 || len(alerts.Groups[0].Rules) < 3 {
		t.Fatal("alert coverage")
	}
	for _, rule := range alerts.Groups[0].Rules {
		if rule.Alert == "" || rule.Expr == "" || rule.For == "" {
			t.Fatal("incomplete rule")
		}
	}
	c := exec.Command("go", "test", "./internal/operations")
	if b, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(b))
	}
}
