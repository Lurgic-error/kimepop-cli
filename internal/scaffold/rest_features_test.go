package scaffold

import (
	"encoding/json"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRESTVersions(t *testing.T) {
	t.Setenv("API_ALIASES", `{"/api/v2":{},"/api/legacy":{"deprecated":"2026-01-01","sunset":"2027-01-01"}}`)
	api := linkedAPI(t, map[string]string{"shop": `{"name":"shop","fields":{"name":"string!"}}`})
	w := api.call("GET", "/api/legacy/shops", "", nil, 200)
	if w.Header().Get("Sunset") != "Fri, 01 Jan 2027 00:00:00 GMT" || !strings.HasPrefix(w.Header().Get("Deprecation"), "@") {
		t.Fatal(w.Header())
	}
	if w = api.call("HEAD", "/api/v2/shops", "", nil, 200); w.Body.Len() != 0 || w.Header().Get("ETag") == "" {
		t.Fatal(w.Body.String())
	}
	if w = api.call("OPTIONS", shopPath, "", nil, 204); !strings.Contains(w.Header().Get("Allow"), "POST") {
		t.Fatal(w.Header())
	}
	r := httptest.NewRequest("POST", shopPath, strings.NewReader(`{}`))
	r.Header.Set("Accept", "application/problem+json")
	w = httptest.NewRecorder()
	api.h.ServeHTTP(w, r)
	var issue struct {
		Code, Title, Detail, Type string
		Status                    int
		Fields                    []string
	}
	if json.Unmarshal(w.Body.Bytes(), &issue) != nil || w.Header().Get("Content-Type") != "application/problem+json" || issue.Code != "VALIDATION_ERROR" || issue.Status != 400 || issue.Fields[0] != "/name" || issue.Title == "" || issue.Detail == "" {
		t.Fatal(w.Body.String())
	}
}
func TestPatchOperations(t *testing.T) {
	api := linkedAPI(t, map[string]string{"shop": `{"name":"shop","jsonPatch":true,"fields":{"name":"string!","note":"string","details":"json","guard":{"type":"string","internal":true}}}`})
	id := api.json("POST", shopPath, `{"name":"shop","note":"hello","details":{"a":"first","b":"second"}}`, 201)["shopId"].(string)
	path := shopPath + "/" + id
	api.call("PATCH", path, "application/merge-patch+json", strings.NewReader(`{"details":{"a":null,"c":"third"}}`), 200)
	details := api.json("GET", path, "", 200)["details"].(map[string]any)
	if details["b"] != "second" || details["c"] != "third" || len(details) != 2 {
		t.Fatal(details)
	}
	patch := func(payload string, code int) {
		api.call("PATCH", path, "application/json-patch+json", strings.NewReader(payload), code)
	}
	patch(`[{"op":"replace","path":"/name","value":"changed"},{"op":"test","path":"/note","value":"wrong"}]`, 409)
	patch(`[{"op":"add","path":"/guard","value":"unsafe"}]`, 400)
	patch(`[{"op":"test","path":"/name","value":"shop"},{"op":"copy","from":"/note","path":"/name"},{"op":"remove","path":"/note"}]`, 200)
	if row := api.json("GET", path, "", 200); row["name"] != "hello" || row["note"] != nil {
		t.Fatal(row)
	}
}
func TestActionResponseSchema(t *testing.T) {
	raw := `{"name":"shop","fields":{"name":"string!"},"customActions":{"submit":{"target":"collection","event":"SUBMITTED","async":true,"output":{"operationId":"string!","state":"string!"}}}}`
	s, err := parseSpec([]byte(raw), false)
	if err != nil {
		t.Fatal(err)
	}
	def, err := compile("shop", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	reply := core.Record{"operationId": "op1", "state": "pending"}
	mods := []core.Module{{Module: def, Authorize: func(core.Record, string, core.Record) bool { return true }, Hooks: map[string]core.ActionHook{"submit": func(c *core.ActionContext) error { c.Data = reply; return nil }}}}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", mods)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, mods, core.Auth{Dev: true}, nil)}
	if r := api.json(http.MethodPost, shopPath+"/submit", "{}", 202); r["operationId"] != "op1" {
		t.Fatal(r)
	}
	reply["undeclared"] = "sensitive"
	if w := api.call("POST", shopPath+"/submit", "application/json", strings.NewReader("{}"), 500); strings.Contains(w.Body.String(), "sensitive") {
		t.Fatal("leak")
	}
	var n int
	if err = db.QueryRow("select count(*) from kp_audit").Scan(&n); err != nil || n != 1 {
		t.Fatal(fmt.Sprint(n), err)
	}
}
func TestAPICompatibilityReport(t *testing.T) {
	startProject(t)
	run(t, true, "m", "shop", "-f", "name:string!")
	write(t, "baseline.json", read(t, "internal/modules/openapi.json"))
	run(t, true, "api-diff", "baseline.json")
	run(t, true, "m", "company", "-f", "name:string!")
	if out := run(t, true, "api-diff", "baseline.json"); !strings.Contains(out, "+ GET /api/v1/companies") {
		t.Fatal(out)
	}
	write(t, "internal/modules/shop/shop.spec.json", `{"name":"shop","actions":["list"],"fields":{"title":"string!"}}`)
	run(t, true, "g")
	if out := run(t, false, "api-diff", "baseline.json"); !strings.Contains(out, "- POST /api/v1/shops") || !strings.Contains(out, "shop.name") {
		t.Fatal(out)
	}
}

func TestStreamingExport(t *testing.T) {
	m := documentModule(t)
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	api.json("POST", assetRoot, `{"name":"alpha"}`, 201)
	api.json("POST", assetRoot, `{"name":"private"}`, 201)
	r := httptest.NewRequest("GET", assetRoot+"/export", nil)
	r.Header.Set("Prefer", "respond-stream")
	w := httptest.NewRecorder()
	api.h.ServeHTTP(w, r)
	if w.Code != 200 || !w.Flushed || w.Header().Get("Content-Length") != "" || !strings.Contains(w.Body.String(), "alpha") || strings.Contains(w.Body.String(), "private") {
		t.Fatal(w.Code, w.Flushed, w.Header(), w.Body.String())
	}
}
