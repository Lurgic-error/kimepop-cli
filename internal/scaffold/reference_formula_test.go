package scaffold

import (
	"fmt"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func linkedAPI(t *testing.T, specs map[string]string) assetAPI {
	t.Helper()
	p := project{modules: map[string]schema.Module{}}
	for name, raw := range specs {
		s, err := parseSpec([]byte(raw), false)
		if err != nil {
			t.Fatal(err)
		}
		m, err := compile(name, s, p.modules)
		if err != nil {
			t.Fatal(err)
		}
		p.modules[name] = m
	}
	if err := p.resolveLinks(); err != nil {
		t.Fatal(err)
	}
	var mods []core.Module
	for _, m := range p.modules {
		mods = append(mods, core.Module{Module: m, Authorize: func(_ core.Record, action string, row core.Record) bool {
			return action != "find" || row["name"] != "private"
		}, Validate: func(core.Record) error { return nil }})
	}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", mods)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return assetAPI{t, core.Handler(db, mods, core.Auth{Dev: true}, nil)}
}
func TestSnapshotFormula(t *testing.T) {
	const product = `{"name":"product","fields":{"name":"string!","rate":{"type":"decimal","precision":10,"scale":2,"required":true}}}`
	const line = `{"name":"line","fields":{"name":"string!","item":{"type":"ref","required":true,"to":"product","mode":"snapshot","copy":{"price":"rate"}},"count":"integer!","cost":{"type":"decimal","precision":16,"scale":2,"computed":{"op":"multiply","args":["price","count"],"version":3}}}}`
	startProject(t)
	for _, name := range []string{"product", "line"} {
		run(t, true, "m", name)
	}
	write(t, "internal/modules/product/product.spec.json", product)
	const file = "internal/modules/line/line.spec.json"
	for _, bad := range []string{strings.Replace(line, "snapshot", "sync", 1), strings.Replace(line, "rate", "name", 1)} {
		write(t, file, bad)
		run(t, false, "g")
	}
	write(t, file, line)
	run(t, true, "g")
	run(t, true, "doctor")
	api := linkedAPI(t, map[string]string{"product": product, "line": line})
	item := func(name string) string {
		return api.json("POST", "/api/v1/products", fmt.Sprintf(`{"name":%q,"rate":"7.25"}`, name), 201)["productId"].(string)
	}
	create := func(id string, status int) core.Record {
		return api.json("POST", "/api/v1/lines", fmt.Sprintf(`{"name":"line","item":%q,"count":2}`, id), status)
	}
	create(item("private"), 403)
	id := item("item")
	r := create(id, 201)
	if r["cost"] != "14.50" {
		t.Fatal(r)
	}
	details := r["metadata"].(core.Record)["calculations"].(core.Record)["cost"].(core.Record)
	if details["op"] != "multiply" || details["version"] != float64(3) || details["result"] != "14.50" {
		t.Fatal(details)
	}
	api.json("PATCH", "/api/v1/products/"+id, `{"rate":"1.00"}`, 200)
	if r = api.json("PATCH", "/api/v1/lines/"+r["lineId"].(string), `{"count":3}`, 200); r["cost"] != "21.75" {
		t.Fatal(r)
	}
}
func TestNumberLifecycle(t *testing.T) {
	const ticket = `{"name":"ticket","statuses":["draft","approved","cancelled"],"fields":{"name":"string!","number":{"type":"sequence","numbering":{"format":"A-{number}","gapless":true,"reserveUntil":"approved","voidOn":"cancelled"}}}}`
	api := linkedAPI(t, map[string]string{"ticket": ticket})
	const path = "/api/v1/tickets"
	state := func(r core.Record, want string) {
		t.Helper()
		if got := r["metadata"].(core.Record)["numberStates"].(core.Record)["number"]; got != want {
			t.Fatal(got, want)
		}
	}
	r := api.json("POST", path, `{"name":"first"}`, 201)
	state(r, "reserved")
	target := path + "/" + r["ticketId"].(string)
	api.json("DELETE", target, `{"reason":"remove"}`, 422)
	state(api.json("PATCH", target+"/status", `{"status":"approved","reason":"checked"}`, 200), "issued")
	api.json("PATCH", target+"/status", `{"status":"cancelled"}`, 422)
	state(api.json("PATCH", target+"/status", `{"status":"cancelled","reason":"withdrawn"}`, 200), "void")
	api.json("PATCH", target+"/status", `{"status":"approved"}`, 422)
	r = api.json("POST", path, `{"name":"second"}`, 201)
	state(r, "reserved")
	if r["number"] != "A-2" {
		t.Fatal(r)
	}
	state(api.json("PATCH", path+"/"+r["ticketId"].(string)+"/status", `{"status":"cancelled","reason":"withdrawn"}`, 200), "void")
	for _, raw := range []string{strings.Replace(ticket, "Until\":\"approved", "Until\":\"missing", 1), strings.Replace(ticket, "On\":\"cancelled", "On\":\"approved", 1)} {
		s, err := parseSpec([]byte(raw), false)
		if err == nil {
			_, err = compile("ticket", s, nil)
		}
		if err == nil {
			t.Fatal(raw)
		}
	}
}
