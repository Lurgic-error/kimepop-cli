package scaffold

import (
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestGeneratedDataTypes(t *testing.T) {
	startProject(t)
	run(t, true, "m", "order", "-f", "name:string!,price:money(18,2)!,weight:quantity(21,3),rate:percentage(5,2),office:address,language:localizedText,location:coordinates,day:dateOnly,calendar:dateRange,contact:phone,website:url,uid:uuid,ul:ulid,time:timeOnly,instant:timestamp,interval:duration,big:bigInteger,code:country,iso:currency")
	fields := property(t, document(t), "components", "schemas", "order", "properties")
	for _, key := range []string{"price", "weight", "office", "language", "location", "calendar"} {
		if property(t, fields, key)["type"] != "object" {
			t.Error(key)
		}
	}
	property(t, fields, "price", "properties", "amount")
	property(t, fields, "weight", "properties", "unit")
	run(t, true, "doctor")
}
func TestConditionalValidation(t *testing.T) {
	startProject(t)
	run(t, true, "m", "invoice")
	spec := `{"name":"invoice","fields":{
 "name":"string!",
 "paid":"boolean!",
 "amount":{"type":"decimal","precision":18,"scale":2,"min":"0.01","requiredWhen":{"paid":true}},
 "reference":{"type":"string","mutableWhen":{"paid":false},"visibleWhen":{"paid":true}},
 "email":"email","phone":"phone","start":"dateOnly","end":"dateOnly",
 "items":{"type":"string","array":true,"minItems":1,"maxItems":2,"uniqueItems":true},
 "company":{"type":"object","properties":{"country":{"type":"country","required":true}}}
 },"rules":[{"kind":"exactlyOne","fields":["email","phone"]},{"kind":"before","fields":["start","end"]}]}`
	file := "internal/modules/invoice/invoice.spec.json"
	write(t, file, spec)
	run(t, true, "g")
	run(t, true, "doctor")
	s, err := parseSpec([]byte(spec), false)
	if err != nil {
		t.Fatal(err)
	}
	compiled, err := compile("invoice", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := core.Module{Module: compiled, Authorize: func(core.Record, string, core.Record) bool { return true }, Validate: func(core.Record) error { return nil }}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	const path = "/api/v1/invoices"
	for _, extra := range []string{`"paid":true,"phone":"+255712345678"`, `"paid":false`, `"paid":false,"phone":"+255712345678","email":"a@example.org"`, `"paid":false,"email":"a@example.org","start":"2026-03-01","end":"2026-02-28"`, `"paid":false,"email":"a@example.org","company":{}`, `"paid":false,"email":"a@example.org","items":["a","a"]`, `"paid":false,"email":"a@example.org","items":[]`, `"paid":false,"email":"a@example.org","items":["a","b","c"]`} {
		api.json("POST", path, `{"name":"test",`+extra+"}", 400)
	}
	r := api.json("POST", path, `{"name":"test","paid":false,"reference":"note","phone":"+255712345678","items":["a"]}`, 201)
	if _, ok := r["reference"]; ok {
		t.Fatal("hidden field returned")
	}
	target := path + "/" + r["invoiceId"].(string)
	api.json("PATCH", target, `{"paid":true}`, 400)
	if r = api.json("PATCH", target, `{"paid":true,"amount":"1234567890123456.78"}`, 200); r["reference"] != "note" {
		t.Fatal("not visible")
	}
	api.json("PATCH", target, `{"reference":"overwrite"}`, 400)
	for _, bad := range []string{strings.Replace(spec, `"paid":true`, `"missing":true`, 1), strings.Replace(spec, "exactlyOne", "badRule", 1), strings.Replace(spec, `"maxItems":2`, `"maxItems":0`, 1)} {
		write(t, file, bad)
		run(t, false, "g")
	}
}

func TestCalculatedReferences(t *testing.T) {
	startProject(t)
	run(t, true, "m", "invoice")
	const spec = `{"name":"invoice","fields":{
 "name":"string!",
 "department":{"type":"string","required":true,"immutable":true},
 "serial":{"type":"sequence","numbering":{"format":"INV/{scope}/{number}","scope":"department","width":4,"start":7}},
 "unitPrice":{"type":"decimal","precision":18,"scale":2,"required":true},
 "count":{"type":"integer","required":true},
 "divisor":{"type":"integer","required":true},
 "gross":{"type":"decimal","precision":22,"scale":2,"computed":{"op":"multiply","args":["unitPrice","count"],"version":1}},
 "part":{"type":"decimal","precision":22,"scale":2,"computed":{"op":"divide","args":["gross","divisor"],"rounding":"halfEven","version":2}}
 }}`
	file := "internal/modules/invoice/invoice.spec.json"
	write(t, file, spec)
	run(t, true, "g")
	run(t, true, "doctor")
	s, err := parseSpec([]byte(spec), false)
	if err != nil {
		t.Fatal(err)
	}
	compiled, err := compile("invoice", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := core.Module{Module: compiled, Authorize: func(core.Record, string, core.Record) bool { return true }, Validate: func(core.Record) error { return nil }}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m}, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	const path = "/api/v1/invoices"
	const input = `{"name":"invoice","department":"FIN","unitPrice":"9007199254740993.01","count":1,"divisor":2}`
	api.json("POST", path, strings.Replace(input, `"divisor":2`, `"divisor":0`, 1), 400)
	first := api.json("POST", path, input, 201)
	if first["serial"] != "INV/FIN/0007" || first["gross"] != "9007199254740993.01" || first["part"] != "4503599627370496.50" {
		t.Fatal(first)
	}
	target := path + "/" + first["invoiceId"].(string)
	updated := api.json("PATCH", target, `{"count":2}`, 200)
	if updated["serial"] != first["serial"] || updated["part"] != "9007199254740993.01" {
		t.Fatal(updated)
	}
	api.json("PATCH", target, `{"part":"123.00"}`, 400)
	if api.json("POST", path, input, 201)["serial"] != "INV/FIN/0008" {
		t.Fatal("sequence gap")
	}
	if api.json("POST", path, strings.Replace(input, "FIN", "HR", 1), 201)["serial"] != "INV/HR/0007" {
		t.Fatal("sequence scope")
	}
	for _, bad := range []string{strings.Replace(spec, `["unitPrice","count"]`, `["part","count"]`, 1), strings.Replace(spec, "multiply", "exec", 1), strings.Replace(spec, "halfEven", "unspecified", 1), strings.Replace(spec, "{scope}/", "", 1)} {
		write(t, file, bad)
		run(t, false, "g")
	}
}

func TestComputedDatesAndVirtualValues(t *testing.T) {
	startProject(t)
	run(t, true, "m", "charge")
	raw := `{"name":"charge","fields":{
 "name":"string!","days":"integer!","start":"dateOnly!","active":"boolean!","values":{"type":"decimal","array":true,"precision":9,"scale":2,"required":true},
 "due":{"type":"dateOnly","computed":{"op":"addDays","args":["start","days"],"version":1}},
 "total":{"type":"decimal","precision":15,"scale":2,"computed":{"op":"sum","args":["values"],"version":1}},
 "charge":{"type":"decimal","precision":15,"scale":2,"computed":{"op":"if","args":["active","total","minimum"],"version":1,"virtual":true}},
 "minimum":{"type":"decimal","precision":15,"scale":2,"default":"1.00"}
 }}`
	write(t, "internal/modules/charge/charge.spec.json", raw)
	run(t, true, "g")
	s, err := parseSpec([]byte(raw), false)
	if err != nil {
		t.Fatal(err)
	}
	compiled, err := compile("charge", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := core.Module{Module: compiled, Authorize: func(core.Record, string, core.Record) bool { return true }, Validate: func(core.Record) error { return nil }}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	path := "/api/v1/charges"
	r := api.json("POST", path, `{"name":"sample","start":"2024-02-28","days":1,"active":true,"values":["2.03","4.55"]}`, 201)
	if r["charge"] != "6.58" || r["total"] != "6.58" || r["due"] != "2024-02-29" {
		t.Fatal(r)
	}
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM kp_records WHERE data ->> 'charge' IS NOT NULL").Scan(&count); err != nil || count != 0 {
		t.Fatal("virtual persisted", count, err)
	}
	target := path + "/" + r["chargeId"].(string)
	if got := api.json("GET", target, "", 200); got["charge"] != "6.58" {
		t.Fatal("missing virtual", got)
	}
	api.json("PATCH", target, `{"active":false}`, 200)
	if got := api.json("GET", target, "", 200); got["charge"] != "1.00" {
		t.Fatal("stale virtual", got)
	}
}

func TestValidationOnlyAndActiveRanges(t *testing.T) {
	startProject(t)
	run(t, true, "m", "permit")
	raw := `{"name":"permit","validateCreate":true,"fields":{
 "office":"string!","code":"string!","window":"dateRange!",
 "serial":{"type":"sequence","numbering":{"format":"REF-{number}"}}
 },"rules":[{"kind":"nonOverlapping","fields":["window","office"]}],
 "indexes":[{"fields":{"office":1,"code":1},"options":{"unique":true,"partialFilterExpression":{"isArchived":false}}}]}`
	write(t, "internal/modules/permit/permit.spec.json", raw)
	run(t, true, "g")
	run(t, true, "doctor")
	property(t, document(t), "paths", "/api/v1/permits/validate", "post", "requestBody", "content", "application/json", "schema", "properties", "office")
	s, err := parseSpec([]byte(raw), false)
	if err != nil {
		t.Fatal(err)
	}
	compiled, err := compile("permit", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := core.Module{Module: compiled, Authorize: func(_ core.Record, action string, r core.Record) bool {
		return action != "create" || r["office"] != "restricted"
	}, Validate: func(core.Record) error { return nil }}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m}, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	const path = "/api/v1/permits"
	const body = `{"office":"A","code":"first","window":{"start":"2026-01-01","end":"2026-10-01"}}`
	api.json("POST", path+"/validate", strings.Replace(body, `"A"`, `"restricted"`, 1), 403)
	api.json("POST", path+"/validate", "{}", 400)
	result := api.json("POST", path+"/validate", body, 200)
	if result["valid"] != true || len(result) != 1 {
		t.Fatal(result)
	}
	for _, table := range []string{"kp_records", "kp_number_register", "kp_sequences", "kp_audit", "kp_outbox"} {
		var count int
		if err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil || count != 0 {
			t.Fatal("dry run committed data", table, count, err)
		}
	}
	created := api.json("POST", path, body, 201)
	if created["serial"] != "REF-1" {
		t.Fatal("test reserved number")
	}
	api.json("POST", path+"/validate", strings.Replace(body, "first", "next", 1), 422)
	api.json("POST", path, strings.Replace(body, "first", "next", 1), 422)
	api.json("POST", path, strings.ReplaceAll(body, "2026", "2027"), 409)
	api.json("POST", path, strings.Replace(body, `"A"`, `"B"`, 1), 201)
	entity := path + "/" + created["permitId"].(string)
	api.json("PATCH", entity+"/archive", `{"reason":"end"}`, 200)
	api.json("POST", path, body, 201)
	api.json("PATCH", entity+"/restore", "{}", 422)
}
