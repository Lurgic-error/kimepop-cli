package store_test

import (
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestVaultTransit(t *testing.T) {
	token := rand.Text()
	key := make([]byte, 32)
	rand.Read(key)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var form struct {
			Ciphertext string
			Context    []byte
		}
		if r.URL.Path != "/v1/transit/decrypt/ring" || r.Method != "POST" || r.Header.Get("X-Vault-Token") != token || json.NewDecoder(r.Body).Decode(&form) != nil || string(form.Context) != `["kp-field-keys-v1","north","sales"]` {
			http.Error(w, "denied", http.StatusForbidden)
			return
		}
		payload, _ := json.Marshal(store.FieldKeys{Active: "one", Keys: map[string][]byte{"one": key}})
		switch form.Ciphertext {
		case "vault:v1:ok":
		case "vault:v1:redirect":
			w.Header().Set("Location", "/v1/transit/decrypt/ring")
			w.WriteHeader(307)
			return
		case "vault:v1:huge":
			payload = []byte(strings.Repeat(" ", 100000))
		case "vault:v1:wrong":
			payload = []byte(`{"active":"invalid"}`)
		case "vault:v1:ambiguous":
			payload = []byte(`{"active":"one","Active":"two"}`)
		default:
			http.Error(w, "denied", http.StatusForbidden)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"data": map[string]string{"plaintext": base64.StdEncoding.EncodeToString(payload)}})
	}))
	defer server.Close()
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	conf := &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS13}
	open := func(url, tenant, secret, cipher string, want bool) {
		t.Helper()
		provider := store.VaultFieldKeys(url, "ring", secret, cipher, tenant, "sales", conf)
		db, err := store.Open(t.Context(), "sqlite", ":memory:", nil, store.WithFieldKeys(provider))
		if db != nil {
			db.Close()
		}
		if (err == nil) != want || err != nil && strings.Contains(err.Error(), token) {
			t.Fatal("incorrect key source result", want)
		}
	}
	open(server.URL, "north", token, "vault:v1:ok", true)
	for _, cipher := range []string{"", "vault:v1:bad", "vault:v1:redirect", "vault:v1:huge", "vault:v1:wrong", "vault:v1:ambiguous"} {
		open(server.URL, "north", token, cipher, false)
	}
	open(server.URL, "other", token, "vault:v1:ok", false)
	open(server.URL, "north", "wrong", "vault:v1:ok", false)
	open("http://localhost", "north", token, "vault:v1:ok", false)
	conf.InsecureSkipVerify = true
	open(server.URL, "north", token, "vault:v1:ok", false)
}
