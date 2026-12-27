package core

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestEnterpriseWiring(t *testing.T) {
	pub, _, _ := ed25519.GenerateKey(nil)
	keys, _ := json.Marshal(map[string]string{"a": base64.RawURLEncoding.EncodeToString(pub)})
	issuer, err := identity.NewAuthority("issuer", "billing", "tenant", "fees", "", keys)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := issuer.Verify(strings.Repeat("a", 8193)); err == nil {
		t.Error("oversized credential")
	}
	for _, tc := range []struct {
		service, tenant string
		queue           bool
		want            int
	}{
		{"billing", "tenant", true, 200}, {"inventory", "tenant", true, 503}, {"billing", "other", true, 503}, {"billing", "tenant", false, 503},
	} {
		db, err := store.Open(t.Context(), "sqlite", ":memory:", nil, store.WithScope(tc.tenant, tc.service))
		if err != nil {
			t.Fatal(err)
		}
		if tc.queue {
			db.Close()
			db, err = store.Open(t.Context(), "sqlite", ":memory:", nil, store.WithScope(tc.tenant, tc.service), store.WithOutbox)
			if err != nil {
				t.Fatal(err)
			}
		}
		var m Module
		m.Path = "/api/v1/prices"
		m.Enterprise = true
		w := httptest.NewRecorder()
		Handler(db, []Module{m}, Auth{Authority: issuer}, nil).ServeHTTP(w, httptest.NewRequest("GET", "/ready", nil))
		db.Close()
		if w.Code != tc.want {
			t.Errorf("database binding got %d want %d", w.Code, tc.want)
		}
	}
}
func TestNodeHeadersAndPrefix(t *testing.T) {
	t.Setenv("API_PREFIX", "/custom/v2/")
	t.Setenv("CORS_ORIGINS", "https://trusted.example")
	docs := []byte(`{"paths":{"/api/v1/prices":{"summary":"/api/v1/prices"}}}`)
	h := Handler(nil, nil, Auth{}, docs)
	for _, tc := range []struct {
		method, path, origin string
		code                 int
	}{
		{"GET", "/health", "", 200}, {"GET", "/ready", "", 503}, {"GET", "/docs", "", 200}, {"GET", "/openapi.json", "", 200}, {"GET", "/docs.json", "", 200}, {"OPTIONS", "/health", "https://trusted.example", 204}, {"OPTIONS", "/health", "https://elsewhere.example", 405},
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(tc.method, tc.path, nil)
		r.Header.Set("Origin", tc.origin)
		r.Header.Set("X-Correlation-ID", strings.Repeat("x", 129))
		r.Header.Set("Accept", "application/json")
		h.ServeHTTP(w, r)
		if w.Code != tc.code || len(w.Header().Get("X-Correlation-ID")) > 128 || w.Header().Get("X-Frame-Options") != "DENY" {
			t.Error(tc.path, w.Code)
		}
		if (w.Header().Get("Access-Control-Allow-Origin") != "") != (tc.code == 204) {
			t.Error("CORS", tc.origin)
		}
		if strings.HasPrefix(tc.path, "/docs") || tc.path == "/openapi.json" {
			if !strings.Contains(w.Body.String(), "/custom/v2/prices") || !strings.Contains(w.Body.String(), "/api/v1/prices") {
				t.Error("prefix rewrote example")
			}
		}
	}
	if string(apiDocument("/api", []byte("bad"))) != "bad" {
		t.Error("corrupted invalid docs")
	}
	t.Setenv("API_PREFIX", "/docs")
	defer func() {
		if recover() == nil {
			t.Error("allowed docs collision")
		}
	}()
	Handler(nil, nil, Auth{}, nil)
}
func TestNodeBodyValidation(t *testing.T) {
	m := Module{}
	m.ID = "taskId"
	route := schema.Route{Action: "create", Bulk: true}
	for _, body := range []string{"", "[]", "null", "{}", "{} {}", "[1]", "{", `{"items":"bad"}`} {
		if _, err := requestItems(httptest.NewRequest("POST", "/", strings.NewReader(body)), m, route); err == nil {
			t.Errorf("accepted %s", body)
		}
	}
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"ids":["x","y"],"reason":"old"}`))
	items, err := requestItems(req, m, schema.Route{Bulk: true, Action: "archive"})
	if err != nil || len(items) != 2 || items[1]["taskId"] != "y" {
		t.Fatal("bulk ids")
	}
	if _, err := requestItems(httptest.NewRequest("POST", "/", strings.NewReader("[]")), m, schema.Route{}); err == nil {
		t.Error("array for single record")
	}
}
