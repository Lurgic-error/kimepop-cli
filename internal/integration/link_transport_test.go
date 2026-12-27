package integration

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestTraceContext(t *testing.T) {
	id, parent := strings.Repeat("a", 32), strings.Repeat("b", 16)
	header := "00-" + id + "-" + parent + "-01"
	if got, span := TraceContext(header); got != id || span != parent || TraceID(header) != id {
		t.Fatal("valid trace lost its parent")
	}
	for _, invalid := range []string{"", header + "\n", header + "," + header, strings.Replace(header, parent, strings.Repeat("0", 16), 1), strings.Replace(header, id, strings.Repeat("0", 32), 1)} {
		if got, span := TraceContext(invalid); len(got) != 32 || got == id || span != "" {
			t.Fatal("malformed context must start an independent trace")
		}
	}
}

func testedLink(t *testing.T) Link {
	t.Helper()
	b, err := os.ReadFile("../../tests/fixtures/service-links.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct{ Integrations []Link }
	if err := json.Unmarshal(b, &fixture); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(Contracts{Version: 1, Service: "orders", Integrations: fixture.Integrations})
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := ParseContracts(raw)
	if err != nil {
		t.Fatal(err)
	}
	return cfg.Integrations[0]
}

func TestLinkTransport(t *testing.T) {
	l := testedLink(t)
	secret := rand.Text() + rand.Text()
	id := rand.Text()
	payload, err := l.Map(map[string]any{"code": "test", "count": 0, "private": secret})
	if err != nil || len(payload) != 2 || payload["reference"] != "TEST" || payload["quantity"] != 0 {
		t.Fatal("unexpected mapping", err)
	}
	if _, err := l.Map(map[string]any{"count": 3}); err == nil {
		t.Fatal("missing required field accepted")
	}
	if _, err := l.Map(map[string]any{"code": "test", "count": "bad"}); err == nil {
		t.Fatal("wrong scalar type accepted")
	}
	var count atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		if r.URL.Path != l.Path || r.Method != "POST" || r.Header.Get("Idempotency-Key") != id || r.Header.Get("X-Kimepop-Source") != l.Source || r.Header.Get("Authorization") != "Bearer "+secret || len(r.Header.Get("traceparent")) != 55 {
			t.Error("incorrect dispatch headers")
		}
		w.Header().Set("X-Kimepop-Receipt", id)
		fmt.Fprint(w, `{"success":true}`)
	}))
	defer srv.Close()
	t.Setenv("APP_ENV", "test")
	t.Setenv(l.Env()+"_TOKEN", secret)
	t.Setenv(l.Env()+"_ORIGIN", srv.URL)
	good := func() (DeliveryResult, error) { return Invoke(context.Background(), l, id, payload) }
	value, err := good()
	if err != nil || value.Status != 200 || value.ReceiptID != id || len(value.TraceID) != 32 || count.Load() != 1 {
		t.Fatal("failed delivery", err)
	}
	if _, err := Invoke(context.Background(), l, "", payload); err == nil {
		t.Fatal("empty delivery ID permitted")
	}
	if _, err := Invoke(context.Background(), l, id, map[string]any{"reference": "value", "unexpected": secret}); err == nil {
		t.Fatal("unmapped value permitted")
	}
	for _, origin := range []string{"", srv.URL + "/path", srv.URL + "?query", strings.Replace(srv.URL, "//", "//name:pw@", 1), "http://example.invalid"} {
		t.Setenv(l.Env()+"_ORIGIN", origin)
		if _, err := good(); err == nil || strings.Contains(err.Error(), secret) || strings.Contains(err.Error(), "name:pw") {
			t.Fatal("invalid origin accepted or leaked credentials")
		}
	}
	t.Setenv(l.Env()+"_ORIGIN", srv.URL)
	t.Setenv("APP_ENV", "production")
	if _, err := good(); err == nil {
		t.Fatal("deployed runtime allowed HTTP")
	}
	t.Setenv("APP_ENV", "test")
	l.Enabled = false
	if _, err := good(); err == nil || count.Load() != 1 {
		t.Fatal("disabled binding made request")
	}
}

func TestLinkResponseValidation(t *testing.T) {
	l := testedLink(t)
	l.TimeoutMS = 60
	id := rand.Text()
	t.Setenv("APP_ENV", "test")
	t.Setenv(l.Env()+"_TOKEN", rand.Text()+rand.Text())
	for _, status := range []int{200, 302, 401, 503, 504} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if status == 504 {
				time.Sleep(120 * time.Millisecond)
			}
			if status == 302 {
				w.Header().Set("Location", "/other")
			}
			w.WriteHeader(status)
			fmt.Fprint(w, `{"success":true}`)
		}))
		t.Setenv(l.Env()+"_ORIGIN", srv.URL)
		result, err := Invoke(context.Background(), l, id, map[string]any{"reference": "ok"})
		srv.Close()
		if err == nil || result.Retryable != (status >= 500) {
			t.Errorf("bad retry policy for %d", status)
		}
	}
}

func TestLinkIssuerFailures(t *testing.T) {
	l := testedLink(t)
	l.ClientCredentials = true
	var calls atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1) }))
	defer target.Close()
	auth := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/redirect":
			http.Redirect(w, r, "/issued", http.StatusTemporaryRedirect)
		case "/issued":
			t.Error("issuer redirect followed")
		case "/busy":
			w.WriteHeader(503)
		case "/bad":
			fmt.Fprint(w, `{"access_token":123,"token_type":"Bearer"}`)
		default:
			w.WriteHeader(401)
		}
	}))
	defer auth.Close()
	file := t.TempDir() + "/ca.pem"
	if err := os.WriteFile(file, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: auth.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	secret := rand.Text() + rand.Text()
	t.Setenv("APP_ENV", "test")
	for k, v := range map[string]string{"_TOKEN": secret, "_ORIGIN": target.URL, "_CLIENT_ID": rand.Text(), "_CLIENT_SECRET": secret, "_TOKEN_CA_FILE": file} {
		t.Setenv(l.Env()+k, v)
	}
	for _, url := range []string{target.URL, auth.URL + "/redirect", auth.URL + "/bad", auth.URL + "/reject", auth.URL + "/issued?query", auth.URL + "/busy"} {
		t.Setenv(l.Env()+"_TOKEN_URL", url)
		r, err := Invoke(context.Background(), l, rand.Text(), map[string]any{"reference": "TEST"})
		if err == nil || r.Retryable != (url == auth.URL+"/busy") || strings.Contains(err.Error(), secret) || calls.Load() != 0 {
			t.Fatal("unexpected issuer failure handling")
		}
	}
}

func TestLinkTransportRetainsOrderedEventHeaders(t *testing.T) {
	l := testedLink(t)
	l.Ordered = true
	stream, id := rand.Text(), rand.Text()
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Kimepop-Stream") != stream || r.Header.Get("X-Kimepop-Sequence") != "1" || r.Header.Get("X-Kimepop-Topic") != l.Topic || r.Header.Get("X-Kimepop-Queue") != "" {
			t.Error("missing or conflicting ordered event headers")
		}
		w.Header().Set("X-Kimepop-Receipt", id)
		fmt.Fprint(w, `{"success":true}`)
	}))
	defer target.Close()
	t.Setenv("APP_ENV", "test")
	t.Setenv(l.Env()+"_ORIGIN", target.URL)
	t.Setenv(l.Env()+"_TOKEN", rand.Text()+rand.Text())
	if _, err := DispatchSequence(context.Background(), l, id, RandomHex(16), map[string]any{"reference": "A"}, stream, 1); err != nil {
		t.Fatal(err)
	}
}
