package core

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
)

func TestVersionedRequestsKeepOriginalAndNegotiateErrors(t *testing.T) {
	t.Setenv("API_ALIASES", `{"/api/v1":{"Deprecated":"2026-01-01","Sunset":"2027-01-01"}}`)
	fields := []string{"unit/role", "area~code"}
	handle := restVersions("/api/v2", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v2/orders/a/b" || r.URL.EscapedPath() != "/api/v2/orders/a%2Fb" {
			t.Fatalf("alias changed resource path %s", r.URL.EscapedPath())
		}
		if !problemDetails(w, problem{422, "INVALID", "check inputs"}, fields) {
			t.Fatal("problem representation ignored")
		}
	}))
	for _, method := range []string{"GET", "HEAD"} {
		r := httptest.NewRequest(method, "/api/v1/orders/a%2Fb", nil)
		r.Header.Set("Accept", "application/problem+json")
		w := httptest.NewRecorder()
		handle.ServeHTTP(w, r)
		if r.URL.EscapedPath() != "/api/v1/orders/a%2Fb" || w.Code != 422 || w.Header().Get("Sunset") != "Fri, 01 Jan 2027 00:00:00 GMT" || w.Header().Get("Deprecation") != "@1767225600" || w.Header().Get("Content-Type") != "application/problem+json" || w.Header().Get("Vary") != "Accept" {
			t.Fatal("alias metadata, status or original request changed")
		}
		if method == "HEAD" {
			if w.Body.Len() != 0 {
				t.Fatal("HEAD included response body")
			}
			continue
		}
		var body struct {
			Fields []string
			Status int
			Code   string
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body.Status != 422 || body.Code != "INVALID" || !slices.Equal(body.Fields, []string{"/unit~1role", "/area~0code"}) {
			t.Fatal("problem details changed")
		}
	}
	if fields[0] != "unit/role" || fields[1] != "area~code" {
		t.Fatal("input fields mutated")
	}
}

func TestAliasesRejectAmbiguousOrInvalidConfiguration(t *testing.T) {
	for _, raw := range []string{"{", `{"/api/v2":{}}`, `{"/api/v1":{"Deprecated":"today"}}`, `{"/api/v1":{"Deprecated":"2026-03-01","Sunset":"2026-02-01"}}`} {
		t.Setenv("API_ALIASES", raw)
		func() {
			defer func() {
				if recover() == nil {
					t.Errorf("invalid alias accepted: %s", raw)
				}
			}()
			restVersions("/api/v2", http.NewServeMux())
		}()
	}
}
func TestOptionsUsesOnlyRoutesForTheSelectedResource(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /orders", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) })
	mux.HandleFunc("POST /orders", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(201) })
	mux.HandleFunc("DELETE /orders/{id}", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })
	for _, tc := range []struct {
		method, path string
		status       int
		allow        string
	}{
		{"OPTIONS", "/orders", 204, "GET, HEAD, POST, OPTIONS"},
		{"OPTIONS", "/orders/1", 204, "DELETE, OPTIONS"},
		{"OPTIONS", "/missing", 404, ""},
		{"POST", "/orders", 201, ""},
	} {
		w := httptest.NewRecorder()
		options(mux).ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, nil))
		if w.Code != tc.status || w.Header().Get("Allow") != tc.allow {
			t.Errorf("%s %s got %d %q", tc.method, tc.path, w.Code, w.Header().Get("Allow"))
		}
	}
}
