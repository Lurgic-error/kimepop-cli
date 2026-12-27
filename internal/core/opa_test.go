package core

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestOPAPolicy(t *testing.T) {
	replies := make(chan string, 1)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var req struct{ Input map[string]string }
		if json.Unmarshal(raw, &req) != nil || req.Input["userId"] != "dev-user" || req.Input["module"] != "shop" || req.Input["action"] != "list" || req.Input["permission"] != "shop:read" || strings.Contains(string(raw), "private") || strings.Contains(string(raw), "@") || r.Header.Get("Authorization") != "" {
			t.Error("unexpected policy input")
		}
		reply := <-replies
		if reply == "redirect" {
			w.Header().Set("Location", "/")
			w.WriteHeader(302)
			return
		}
		io.WriteString(w, reply)
	}))
	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())
	var m Module
	m.Key = "shop"
	m.Path = "/api/v1/shops"
	m.ID = "shopId"
	m.Routes = []schema.Route{{Method: "GET", Path: m.Path, Action: "list", Permission: "shop:read"}}
	m.Authorize = func(Record, string, Record) bool { return true }
	ms := []Module{m}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", ms)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = NewOPAPolicy(ms, "http://example.org/v1/data/test", nil); err == nil {
		t.Fatal("insecure policy")
	}
	layer, err := NewOPAPolicy(ms, srv.URL+"/v1/data/shop/allow", &tls.Config{RootCAs: pool})
	if err != nil {
		t.Fatal(err)
	}
	h := Handler(db, ms, Auth{Dev: true}, nil, layer)
	call := func(code int) {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", m.Path, nil)
		r.Header.Set("Authorization", "Bearer private")
		h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatal(code, w.Code)
		}
	}
	for _, raw := range []string{`{"result":false}`, `{}`, `{"result":true,"result":false}`, `{"result":"true"}`, "redirect", `{"result":true}`} {
		replies <- raw
		if raw == `{"result":true}` {
			call(200)
		} else {
			call(403)
		}
	}
	srv.Close()
	call(403)
}
