package core

import (
	"crypto/tls"
	"encoding/json"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestAccountPublisher(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var n app.AccountNotice
		if json.NewDecoder(r.Body).Decode(&n) != nil || n.EventID != "trial" || r.Header.Get("Idempotency-Key") != "trial" {
			t.Error("notice mismatch")
		}
		if calls.Add(1) == 1 {
			w.WriteHeader(503)
			return
		}
		w.WriteHeader(202)
	}))
	defer server.Close()
	trust := server.Client().Transport.(*http.Transport).TLSClientConfig
	client, err := NewAccountPublisher(server.URL, trust)
	if err != nil {
		t.Fatal(err)
	}
	msg := app.AccountNotice{EventID: "trial"}
	if client(t.Context(), msg) == nil || client(t.Context(), msg) != nil {
		t.Fatal("ack handling")
	}
	if _, err = NewAccountPublisher(server.URL, &tls.Config{InsecureSkipVerify: true}); err == nil {
		t.Fatal("untrusted transport")
	}
}
