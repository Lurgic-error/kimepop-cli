package core

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestNodeActionMiddleware(t *testing.T) {
	var m Module
	m.Key = "invoice"
	m.Path = "/api/v1/invoices"
	m.CustomActions = map[string]schema.Action{"report": {Target: "query"}}
	m.Routes = []schema.Route{{Action: "report", Method: "GET", Path: m.Path + "/report", Permission: "invoice:report"}}
	m.Authorize = func(Record, string, Record) bool { return true }
	var calls string
	m.Hooks = map[string]ActionHook{"report": func(*ActionContext) error { calls += "hook"; return nil }}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	layer := func(name string) func(http.Handler) http.Handler {
		return func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls += name; next.ServeHTTP(w, r) })
		}
	}
	hooks := ActionMiddleware{"invoice": {"report": {layer("a"), layer("b")}, "other": {layer("wrong")}}}
	for _, dev := range []bool{false, true} {
		h := Handler(db, []Module{m}, Auth{Dev: dev}, nil, hooks)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", m.Path+"/report", nil))
		if !dev && (w.Code != 401 || calls != "") || dev && (w.Code != 200 || calls != "abhook") {
			t.Errorf("dev %t: %d, %s", dev, w.Code, calls)
		}
	}
}
