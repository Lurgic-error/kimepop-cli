package scaffold

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestServiceReference(t *testing.T) {
	const spec = `{"name":"bill","fields":{"name":"string!","company":{"type":"string","externalContract":"registry.company.v1","required":true}}}`
	s, err := parseSpec([]byte(spec), false)
	if err != nil {
		t.Fatal(err)
	}
	def, err := compile("bill", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	mod := core.Module{Module: def, Authorize: func(core.Record, string, core.Record) bool { return true }, Validate: func(core.Record) error { return nil }}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{mod})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := func() assetAPI { return assetAPI{t, core.Handler(db, []core.Module{mod}, core.Auth{Dev: true}, nil)} }
	api().json("POST", "/api/v1/bills", `{"name":"bill","company":"valid"}`, 403)
	mod.ResolveReference = func(ctx context.Context, actor core.Record, contract, id string) bool {
		return ctx.Err() == nil && actor["userId"] != nil && contract == "registry.company.v1" && id == "valid"
	}
	api().json("POST", "/api/v1/bills", `{"name":"bill","company":"unknown"}`, 403)
	r := api().json("POST", "/api/v1/bills", `{"name":"bill","company":"valid"}`, 201)
	api().json("PATCH", "/api/v1/bills/"+r["billId"].(string), `{"company":"unknown"}`, 403)
	startProject(t)
	run(t, true, "m", "bill")
	write(t, "internal/modules/bill/bill.spec.json", spec)
	run(t, true, "g")
	path := "internal/modules/bill/references.go"
	original := read(t, path) + "\n// authored\n"
	write(t, path, original)
	run(t, true, "g")
	if read(t, path) != original {
		t.Fatal("lost resolver")
	}
	write(t, "internal/modules/bill/bill.spec.json", strings.Replace(spec, "registry.company.v1", "http://invalid", 1))
	run(t, false, "g")
}
func TestBatchAndExportCursor(t *testing.T) {
	m := documentModule(t)
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	var changes []core.Record
	for batch := range 3 {
		var inputs []core.Record
		for i := range 80 {
			inputs = append(inputs, core.Record{"name": fmt.Sprintf("row%d-%d", batch, i)})
		}
		b, _ := json.Marshal(inputs)
		w := api.call("POST", assetRoot+"/bulk", "application/json", strings.NewReader(string(b)), 201)
		var result struct{ Data []core.Record }
		if err = json.Unmarshal(w.Body.Bytes(), &result); err != nil || len(result.Data) != 80 {
			t.Fatal("bulk create", err)
		}
		changes = nil
		for _, r := range result.Data {
			changes = append(changes, core.Record{"assetId": r["assetId"], "name": "changed"})
		}
		b, _ = json.Marshal(changes)
		api.call("PATCH", assetRoot+"/bulk", "application/json", strings.NewReader(string(b)), 200)
	}
	api.json("POST", assetRoot, `{"name":"private"}`, 201)
	seen := map[string]bool{}
	cursor := "start"
	for range 5 {
		req := httptest.NewRequest("GET", assetRoot+"/export?limit=73", nil)
		req.Header.Set("X-Export-After", cursor)
		w := httptest.NewRecorder()
		api.h.ServeHTTP(w, req)
		if w.Code != 200 {
			t.Fatal(w.Code)
		}
		rows, err := csv.NewReader(w.Body).ReadAll()
		if err != nil || len(rows) > 74 {
			t.Fatal("invalid CSV", err)
		}
		for _, r := range rows[1:] {
			if seen[r[0]] || r[1] != "changed" {
				t.Fatal("duplicate or unapproved row")
			}
			seen[r[0]] = true
		}
		cursor = w.Header().Get("X-Export-Next")
		if cursor == "" {
			break
		}
	}
	if len(seen) != 240 {
		t.Fatal("export count", len(seen))
	}
}
