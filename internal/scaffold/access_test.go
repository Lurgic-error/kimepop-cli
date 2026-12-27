package scaffold

import (
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestScopedPermissions(t *testing.T) {
	const spec = `{"name":"ticket","accessRules":[{"name":"assigned","actions":["create","find","update"],"effect":"allow","match":{"branch":"branch","department":"department","team":"team","owner":"userId","region":"region"},"claims":{"purpose":"support"},"from":"2026-01-01T00:00:00Z","until":"2099-03-01T00:00:00Z"},{"name":"blocked","actions":["find"],"effect":"deny","claims":{"blocked":"yes"}}],"fields":{"name":"string!","branch":"string!","department":"string!","team":"string!","region":"string!","owner":"string!","phone":{"type":"string","classification":"pii","readPermission":"ticket:phone","writePermission":"ticket:changePhone","mask":"last4"}}}`
	s, err := parseSpec([]byte(spec), false)
	if err != nil {
		t.Fatal(err)
	}
	m, err := compile("ticket", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	mod := core.Module{Module: m, Authorize: func(core.Record, string, core.Record) bool { return true }, Validate: func(core.Record) error { return nil }}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{mod})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a := application.New(db, []core.Module{mod}, core.Auth{})
	row := core.Record{"name": "test", "region": "T", "branch": "local", "department": "helpdesk", "team": "one", "owner": "u", "phone": "123456789"}
	user := core.Record{"userId": "u", "branch": "local", "department": "helpdesk", "team": "one", "region": "T", "purpose": "support"}
	req := application.Request{Module: mod, Route: schema.Route{Action: "create"}, Actor: user, Items: []core.Record{row}}
	call := func(ok bool) core.Record {
		t.Helper()
		result, _, err := a.Execute(t.Context(), req)
		if (err == nil) != ok {
			t.Fatal(req.Route.Action, err)
		}
		r, _ := result.(core.Record)
		return r
	}
	call(false)
	req.Grants = []string{"ticket:changePhone"}
	created := call(true)
	req.ID = created["ticketId"].(string)
	req.Route.Action = "find"
	req.Items = nil
	if val := call(true)["phone"]; val != "****6789" {
		t.Fatal("mask", val)
	}
	req.Grants = []string{"ticket:phone"}
	if call(true)["phone"] != "123456789" {
		t.Fatal("permission denied")
	}
	for key, value := range map[string]string{"userId": "other", "department": "finance", "branch": "distant", "team": "two", "region": "W", "blocked": "yes", "purpose": "sales"} {
		was := user[key]
		user[key] = value
		call(false)
		user[key] = was
	}
	req.Route.Action = "update"
	req.Items = []core.Record{{"phone": "other"}}
	call(false)
	req.Grants = []string{"*"}
	req.Items = []core.Record{{"team": "two"}}
	call(false)
	var body string
	if err = db.QueryRow("SELECT event FROM kp_audit").Scan(&body); err != nil || strings.Contains(body, "123456789") {
		t.Fatal("sensitive audit")
	}
	if decision := application.ExplainAccess(mod, user, "find", row, time.Date(2100, 1, 1, 0, 0, 0, 0, time.UTC)); decision.Allowed || decision.Reason == "" {
		t.Fatal(fmt.Sprint(decision))
	}
	startProject(t)
	run(t, true, "m", "ticket")
	path := "internal/modules/ticket/ticket.spec.json"
	write(t, path, spec)
	run(t, true, "g")
	run(t, true, "doctor")
	if out, err := exec.Command("go", "test", "-run", "^TestReferenceContracts$", "./internal/modules").CombinedOutput(); err != nil {
		t.Fatalf("scoped reference fixture: %s", out)
	}
	write(t, path, strings.Replace(spec, `"name":"ticket"`, `"name":"ticket","exportFields":["phone"]`, 1))
	run(t, false, "g")
}
