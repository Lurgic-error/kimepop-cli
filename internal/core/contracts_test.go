package core

import (
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestContractAuthorization(t *testing.T) {
	auth := Auth{Secret: []byte(rand.Text() + rand.Text())}
	ops := []Operation{{ID: "approve", Method: "POST", Path: "/v1/rates/{id}", Permission: "rates:approve", IfMatch: true, Idempotent: true}, {ID: "private", Private: true, Path: "/private", Method: "GET", Permission: "rates:approve"}}
	calls := 0
	handler := func(w http.ResponseWriter, r *http.Request, actor Record) {
		calls++
		if actor["userId"] != "u" || r.PathValue("id") != "abc" {
			t.Error("actor or path lost")
		}
		w.WriteHeader(204)
	}
	router := ContractRouter(nil, auth, ops, map[string]Endpoint{"approve": handler, "private": handler}, http.NotFoundHandler())
	token := func(grant string) string {
		s, e := auth.Tokens().Sign(Record{"userId": "u"}, []string{grant})
		if e != nil {
			t.Fatal(e)
		}
		return "Bearer " + s
	}
	valid := token("rates:approve")
	for _, tc := range []struct {
		auth, version, key string
		want               int
	}{{"", "", "", 401}, {token("rates:read"), "", "", 403}, {valid, "", "k", 428}, {valid, "v", "", 400}, {valid, "v", "k", 204}} {
		r := httptest.NewRequest("POST", "/v1/rates/abc", nil)
		r.Header.Set("Authorization", tc.auth)
		r.Header.Set("If-Match", tc.version)
		r.Header.Set("Idempotency-Key", tc.key)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Errorf("got %d want %d", w.Code, tc.want)
		}
	}
	r := httptest.NewRequest("GET", "/private", nil)
	r.Header.Set("Authorization", valid)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, r)
	if w.Code != 403 || calls != 1 {
		t.Fatal("failed to isolate private handler")
	}
}

func TestPublicBindingsAreSeparate(t *testing.T) {
	ops := []Operation{
		{ID: "view", Method: "GET", Path: "/view", Permission: "public", Anonymous: true},
		{ID: "report", Method: "POST", Path: "/report", Permission: "public", Anonymous: true, Idempotent: true},
		{ID: "private", Method: "GET", Path: "/private", Permission: "public", Private: true, Anonymous: true},
		{ID: "closed", Method: "GET", Path: "/closed", Permission: "public"},
		{ID: "unbound", Method: "GET", Path: "/unbound", Permission: "public", Anonymous: true},
	}
	visits := 0
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		visits++
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("credential reached public handler")
		}
		w.WriteHeader(204)
	})
	protected := map[string]Endpoint{"unbound": func(http.ResponseWriter, *http.Request, Record) { t.Error("protected binding exposed") }}
	router := ContractRouterWithPublic(nil, Auth{}, ops, protected, map[string]http.Handler{"view": handler, "report": handler, "private": handler, "closed": handler}, http.NotFoundHandler())
	for _, tc := range []struct {
		method, path, key string
		want              int
	}{
		{"GET", "/view", "", 204}, {"POST", "/report", "", 400}, {"POST", "/report", "  ", 400}, {"POST", "/report", "key", 204}, {"GET", "/private", "", 403}, {"GET", "/closed", "", 401}, {"GET", "/unbound", "", 403},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		if tc.path == "/view" {
			req.Header.Set("Authorization", "Bearer ignored")
			req.Header.Set("Cookie", "a=1")
		}
		req.Header.Set("Idempotency-Key", tc.key)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != tc.want || w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s returned %d want %d", tc.path, w.Code, tc.want)
		}
	}
	if visits != 2 {
		t.Errorf("public calls: %d", visits)
	}
}

func TestImportedRoutesApplyRequestBoundaries(t *testing.T) {
	op := Operation{ID: "receive", Path: "/reports", Method: "POST", Anonymous: true, Permission: "public", Idempotent: true}
	hits := 0
	handler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { hits++; w.WriteHeader(202) })
	h := ContractRouterWithPublic(nil, Auth{}, []Operation{op}, nil, map[string]http.Handler{"receive": handler}, http.NotFoundHandler())
	for _, tc := range []struct {
		suffix string
		keys   []string
		status int
	}{
		{"", []string{"ok"}, 202}, {"", []string{"one", "two"}, 400}, {"?filter=%ZZ", []string{"ok"}, 400},
	} {
		r := httptest.NewRequest("POST", "/reports"+tc.suffix, nil)
		r.Header["Idempotency-Key"] = tc.keys
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.status || w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Header().Get("X-Correlation-ID") == "" {
			t.Errorf("response %d, want %d and middleware headers", w.Code, tc.status)
		}
	}
	if hits != 1 {
		t.Errorf("unsafe requests reached handler: %d", hits)
	}
}
