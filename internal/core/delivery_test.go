package core

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestRelay(t *testing.T) {
	for _, url := range []string{"http://example.org", "https://u:p@example.org", "https://example.org?q=foo", "https://", "garbage"} {
		if _, err := NewPublisher(url, &tls.Config{}); err == nil {
			t.Fatal("unsafe destination", url)
		}
	}
	var status int
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.Header.Get("Idempotency-Key") != "event" || r.Header.Get("Content-Type") != "application/json" {
			t.Error("missing headers")
		}
		var msg application.Message
		if json.NewDecoder(r.Body).Decode(&msg) != nil || msg.Name != "PAYMENT" {
			t.Error("payload")
		}
		w.Header().Set("Location", "/other")
		w.WriteHeader(status)
	}))
	defer server.Close()
	pool := x509.NewCertPool()
	pool.AddCert(server.Certificate())
	publish, err := NewPublisher(server.URL, &tls.Config{RootCAs: pool})
	if err != nil {
		t.Fatal(err)
	}
	for _, code := range []int{204, 202, 302, 400, 503} {
		status = code
		err = publish(t.Context(), application.Message{EventID: "event", Name: "PAYMENT"})
		if (err == nil) != (code < 300) {
			t.Fatal(code, err)
		}
	}
}

func TestReadiness(t *testing.T) {
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	h := Handler(db, nil, Auth{}, nil)
	for _, want := range []int{200, 503} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "/ready", nil))
		if w.Code != want {
			t.Errorf("got %d want %d", w.Code, want)
		}
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("readiness %d must not be cached", want)
		}
		db.Close()
	}
}
