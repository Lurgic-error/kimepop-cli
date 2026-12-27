package operations

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRolloutSettings(t *testing.T) {
	var s Settings
	p := filepath.Join(t.TempDir(), "flags.json")
	update := func(raw string, ok bool) {
		t.Helper()
		if err := os.WriteFile(p, []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		if err := s.Reload(p, "production"); (err == nil) != ok {
			t.Fatal(raw, err)
		}
	}
	update(`{"revision":1,"environment":"production","flags":{"one":100,"off":0,"preview":50}}`, true)
	if !s.Enabled("one", "tenant") || s.Enabled("off", "tenant") || s.Enabled("one", "") || s.Enabled("absent", "tenant") {
		t.Error("rollout defaults")
	}
	seen := map[bool]bool{}
	for _, id := range strings.Split("abcdefghijklmnopqrstuvwxyz", "") {
		seen[s.Enabled("preview", id)] = true
	}
	if len(seen) != 2 {
		t.Fatal("no ramp")
	}
	for _, bad := range []string{`{"revision":1,"environment":"production","flags":{}}`, `{"revision":2,"environment":"test","flags":{}}`, `{"revision":2,"environment":"production","flags":{"a":101}}`, `{"revision":2,"environment":"production","flags":{"a":0,"a":99}}`, `{"revision":2,"environment":"production","flags":{},"extra":true}`} {
		update(bad, false)
	}
	if !s.Enabled("one", "tenant") || len(s.History()) != 1 {
		t.Fatal("failed reload modified settings")
	}
	update(`{"revision":2,"environment":"production","flags":{"one":0}}`, true)
	s.Handler(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		if Feature(r.Context(), "one", "tenant") {
			t.Fatal("revoked feature")
		}
	})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil))
	if len(s.History()) != 2 || s.History()[1].Revision != 2 {
		t.Fatal("missing history")
	}
}
func TestMountedSettings(t *testing.T) {
	p := filepath.Join(t.TempDir(), "secret")
	t.Setenv("JWT_SECRET_FILE", p)
	t.Setenv("JWT_SECRET", "")
	if err := LoadSecrets(); err == nil {
		t.Error("missing secret")
	}
	os.WriteFile(p, []byte("synthetic\n"), 0600)
	if err := LoadSecrets(); err != nil || os.Getenv("JWT_SECRET") != "synthetic" {
		t.Error("missing mounted value", err)
	}
	if err := LoadSecrets(); err == nil {
		t.Error("ambiguous secrets")
	}
}
func TestCertificateRenewal(t *testing.T) {
	s := httptest.NewTLSServer(nil)
	defer s.Close()
	cert := s.TLS.Certificates[0]
	dir := t.TempDir()
	c, k := dir+"/cert", dir+"/key"
	os.WriteFile(c, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Certificate[0]}), 0600)
	os.WriteFile(k, []byte("invalid"), 0600)
	load := Certificate(c, k)
	if _, err := load(&tls.ClientHelloInfo{}); err == nil {
		t.Fatal("invalid cert")
	}
	raw, err := x509.MarshalPKCS8PrivateKey(cert.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(k, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: raw}), 0600)
	if pair, err := load(&tls.ClientHelloInfo{}); err != nil || len(pair.Certificate) == 0 {
		t.Fatal("renewed certificate unavailable", err)
	}
}
