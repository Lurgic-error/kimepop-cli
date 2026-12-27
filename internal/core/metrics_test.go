package core

import (
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProtectedMetrics(t *testing.T) {
	auth := Auth{Secret: []byte(rand.Text() + rand.Text())}
	call := func(h http.Handler, path, grant string, want int) string {
		t.Helper()
		req := httptest.NewRequest("GET", path, nil)
		if grant != "" {
			token, err := auth.Tokens().Sign(Record{"userId": "scraper"}, []string{grant})
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s got %d want %d", path, w.Code, want)
		}
		return w.Body.String()
	}
	t.Setenv("METRICS_ENABLED", "false")
	call(Handler(nil, nil, auth, nil), "/metrics", "metrics:read", 404)
	t.Setenv("METRICS_ENABLED", "true")
	h := Handler(nil, nil, auth, nil)
	call(h, "/metrics", "", 401)
	call(h, "/metrics", "asset:read", 403)
	call(h, "/health", "", 200)
	call(h, "/unregistered/private-name?secret=secret-value", "", 404)
	out := call(h, "/metrics", "metrics:read", 200)
	for _, line := range []string{`kimepop_http_requests_total{class="2xx"} 1`, `kimepop_http_requests_total{class="4xx"} 1`, "kimepop_http_request_duration_seconds_sum", "kimepop_http_in_flight 0"} {
		if !strings.Contains(out, line) {
			t.Errorf("metrics missing %q", line)
		}
	}
	for _, secret := range []string{"private-name", "secret-value", "scraper"} {
		if strings.Contains(out, secret) {
			t.Fatal("metrics exposed user input")
		}
	}
}

func TestProtectedLatency(t *testing.T) {
	auth := Auth{Secret: []byte(rand.Text() + rand.Text())}
	t.Setenv("METRICS_ENABLED", "true")
	h := withMetrics(auth, nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/login":
			w.WriteHeader(401)
		case "/limit":
			w.WriteHeader(429)
		case "/fault":
			w.WriteHeader(500)
		default:
			w.WriteHeader(204)
		}
	}))
	for _, path := range []string{"/login", "/limit", "/ok", "/fault"} {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", path, nil))
	}
	token, err := auth.Tokens().Sign(Record{"userId": "meter"}, []string{"metrics:read"})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "/metrics", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	for _, line := range []string{"# TYPE kimepop_http_latency_seconds histogram", `kimepop_http_latency_seconds_bucket{le="+Inf"} 4`, "kimepop_http_request_duration_seconds_count 4", "# TYPE kimepop_http_request_duration_seconds summary", "kimepop_http_latency_seconds_count 4", "kimepop_http_auth_failures_total 1", "kimepop_http_rate_limited_total 1", "kimepop_http_server_error_ratio 0.25"} {
		if !strings.Contains(w.Body.String(), line) {
			t.Error("missing", line)
		}
	}
}
