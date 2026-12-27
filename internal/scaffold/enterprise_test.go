package scaffold

import (
	"context"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestDomainBoundary(t *testing.T) {
	policy := read(t, "testdata/policy_test.go")
	t.Chdir(t.TempDir())
	run(t, true, "new", "inventory", "--enterprise")
	t.Chdir("inventory")
	write(t, "policy_test.go", policy)
	run(t, true, "m", "price", "-f", "amount:integer!,locality:string!")
	run(t, true, "doctor")
	for _, p := range []string{"AGENTS.md", "internal/domain/price/entity_gen.go", "internal/domain/price/rules.go", "internal/application/price/ports_gen.go", "architecture_test.go"} {
		if _, err := os.Stat(p); err != nil {
			t.Errorf("missing %s", p)
		}
	}
	if t.Failed() {
		return
	}
	write(t, "internal/domain/price/rules.go", `package domain
import "errors"
func Validate(entity Entity)error{if entity.Amount<0{return errors.New("amount must be nonnegative")};return nil}
func Permit(actor Record,action string,record Record)bool{return actor["office"]=="north"}
`)
	write(t, "internal/domain/price/rules_test.go", `package domain
 import "testing"
 func TestLocalPolicy(t *testing.T){
 if Validate(Entity{Amount:-1})==nil||Validate(Entity{Amount:1})!=nil{t.Fatal("price rule")}
 if Permit(Record{"office":"south"},"approve",nil)||!Permit(Record{"office":"north"},"approve",nil){t.Fatal("region rule")}
 }`)
	run(t, true, "g")
	cmd := exec.Command("go", "test", "./...")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%s", out)
	}
	write(t, "internal/domain/price/leak.go", `package domain
 import _ "database/sql"
 `)
	cmd = exec.Command("go", "test", "-run", "^TestArchitecture$", ".")
	if out, err := cmd.CombinedOutput(); err == nil || !strings.Contains(string(out), "database/sql") {
		t.Fatalf("layer violation not caught: %s", out)
	}
}

func TestEnterpriseDefaults(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "inventory", "--enterprise")
	t.Chdir("inventory")
	run(t, true, "m", "price", "-f", "amount:integer!")
	run(t, true, "doctor")
	run(t, false, "doctor", "--strict")
	write(t, "boundary_test.go", `package main
 import(
 "testing"
 "kimepop.local/inventory/internal/core"
 "kimepop.local/inventory/internal/modules"
 )
 func TestDefaultDeny(t *testing.T){
 m:=modules.All[0]
 for _,action:=range []string{"create","find","approve"}{
 if m.Authorize(core.Record{"userId":"x"},action,core.Record{"amount":1}){t.Fatalf("unspecified %s allowed",action)}
 }
 }`)
	cmd := exec.Command("go", "test", "./...")
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%s", b)
	}
	if out, err := exec.Command("go", "build", "-o", "api", ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %s", out)
	}
	check := func(mode, proxy, expected string) {
		ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "./api")
		cmd.Env = append(os.Environ(), "TRUST_PROXY="+proxy, "APP_ENV=development", "AUTH_MODE="+mode, "DB_DRIVER=sqlite", "DATABASE_URL=:memory:", "JWT_ISSUER=", "JWT_AUDIENCE=")
		if out, err := cmd.CombinedOutput(); err == nil || !strings.Contains(string(out), expected) {
			t.Fatalf("expected %s, got %s", expected, out)
		}
	}
	check("dev", "", "AUTH_MODE")
	check("jwt", "", "JWT_ISSUER")
	check("jwt", "true", "TRUST_PROXY")
}

func TestUpgradeSecondStarter(t *testing.T) {
	sourceV2 := strings.ReplaceAll(read(t, "testdata/legacy_v2.txt"), source, "kimepop.local/inventory")
	startProject(t)
	write(t, "main.go", sourceV2)
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") == sourceV2 {
		t.Fatal("v0.2 starter never receives startup guards")
	}
	authored := sourceV2 + "\n// custom wiring\n"
	write(t, "main.go", authored)
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") != authored {
		t.Fatal("custom wiring overwritten")
	}
}

func TestUpgradeThirdStarter(t *testing.T) {
	sourceV3 := strings.ReplaceAll(read(t, "testdata/legacy_v3.txt"), source, "kimepop.local/inventory")
	startProject(t)
	write(t, "main.go", sourceV3)
	run(t, true, "upgrade", "--allow-dirty")
	for _, s := range []string{"JWT_PUBLIC_KEYS", "TENANT_ID", "SERVICE_PURPOSE", "WithScope", "WithOutbox", "ListenAndServeTLS", "outbox-worker"} {
		if !strings.Contains(read(t, "main.go"), s) {
			t.Errorf("missing startup control %s", s)
		}
	}
	authored := sourceV3 + "\n// custom deployment\n"
	write(t, "main.go", authored)
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") != authored {
		t.Fatal("overwrote custom startup")
	}
}

func TestUpgradeActorDates(t *testing.T) {
	old := strings.ReplaceAll(read(t, "testdata/legacy_v4.txt"), source, "kimepop.local/inventory")
	startProject(t)
	write(t, "main.go", old)
	run(t, true, "upgrade", "--allow-dirty")
	mustContain(t, read(t, "main.go"), "ActorDateFields: modules.ActorDateFields")
	custom := old + "\n// custom deployment\n"
	write(t, "main.go", custom)
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") != custom {
		t.Fatal("custom startup overwritten")
	}
}
