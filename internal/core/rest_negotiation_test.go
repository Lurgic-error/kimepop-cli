package core

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

// A denial must retain its HTTP status in the audit wrapper while the
// client explicitly requests the same representation as other API errors.
func TestProblemNegotiationAcrossDenialAudit(t *testing.T) {
	t.Setenv("API_ALIASES", "")
	for _, tc := range []struct {
		accept string
		want   bool
	}{
		{"", false}, {"*/*", false}, {"application/json", false},
		{"application/problem+json;q=0", false},
		{"application/problem+json;q=0.000, application/json", false},
		{"application/json, application/problem+json;q=0.5", false},
		{"application/problem+json;q=1.1", false},
		{"application/problem+jsonx", false},
		{"text/plain;note=\"application/problem+json\"", false},
		{"text/plain;note=\"none,application/problem+json,here\"", false},
		{"application/problem+json", true},
		{"APPLICATION/PROBLEM+JSON", true},
		{"application/problem+json; q=0.8, application/json;q=0.2", true},
	} {
		for _, audit := range []bool{false, true} {
			var recorded int
			handle := restVersions("/api/v1", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if audit {
					status := &responseStatus{ResponseWriter: w}
					defer func() { recorded = status.code }()
					w = status
				}
				fail(w, forbidden)
			}))
			req := httptest.NewRequest("GET", "/api/v1/claims", nil)
			req.Header.Set("Accept", tc.accept)
			w := httptest.NewRecorder()
			handle.ServeHTTP(w, req)
			problem := w.Header().Get("Content-Type") == "application/problem+json"
			if problem != tc.want || w.Code != 403 || audit && recorded != 403 {
				t.Errorf("accept %q audit %v status %d recorded %d problem %v", tc.accept, audit, w.Code, recorded, problem)
				continue
			}
			var response Record
			if json.Unmarshal(w.Body.Bytes(), &response) != nil {
				t.Fatal("response must be JSON")
			}
			if tc.want {
				if len(response) != 6 || response["code"] != "AUTHORIZATION_ERROR" || response["type"] != "about:blank" || response["status"] != float64(403) || w.Header().Get("Vary") != "Accept" {
					t.Fatal("denial must use the requested problem representation")
				}
			} else if response["success"] != false || response["error"] == nil {
				t.Fatal("legacy envelope changed")
			}
		}
	}
}

func TestProblemNegotiationForUnknownRoutes(t *testing.T) {
	t.Setenv("API_ALIASES", "")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/claims", func(w http.ResponseWriter, r *http.Request) {
		send(w, 200, Record{"success": true})
	})
	handler := restVersions("/api/v1", mux)
	for _, tc := range []struct {
		method, path, code string
		status             int
	}{
		{"GET", "/api/v1/claims", "", 200},
		{"GET", "/api/v1/undefined?private=sample-only", "NOT_FOUND", 404},
		{"HEAD", "/api/v1/undefined", "NOT_FOUND", 404},
		{"PATCH", "/api/v1/claims", "METHOD_NOT_ALLOWED", 405},
	} {
		for _, requested := range []bool{false, true} {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			if requested {
				req.Header.Set("Accept", "application/problem+json")
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, req)
			if w.Code != tc.status || strings.Contains(w.Body.String(), "sample-only") {
				t.Fatal("route status or request isolation changed")
			}
			if tc.status == 405 && !slices.Contains(strings.Split(w.Header().Get("Allow"), ", "), "GET") {
				t.Fatal("method rejection lost Allow")
			}
			if tc.status == 200 {
				if w.Header().Get("Content-Type") != "application/json" || w.Body.String() != "{\"success\":true}\n" {
					t.Fatal("success changed")
				}
			} else if !requested {
				if !strings.HasPrefix(w.Header().Get("Content-Type"), "text/plain") {
					t.Fatal("the default router response changed")
				}
			} else if w.Header().Get("Content-Type") != "application/problem+json" {
				t.Errorf("expected a problem representation for %s %d", tc.method, tc.status)
			} else if tc.method == "HEAD" {
				if w.Body.Len() != 0 {
					t.Fatal("HEAD must remain empty")
				}
			} else {
				var response Record
				if json.Unmarshal(w.Body.Bytes(), &response) != nil || response["code"] != tc.code || len(response) != 6 {
					t.Fatal("missing route error identity")
				}
			}
		}
	}
}
