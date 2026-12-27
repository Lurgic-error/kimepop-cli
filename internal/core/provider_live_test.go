package core

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"log"
	"maps"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

type liveTenant struct{ revoked bool }

func (l *liveTenant) Revoked(context.Context, string) (bool, error) { return l.revoked, nil }
func (l *liveTenant) TenantRoles(context.Context) (map[string][]string, error) {
	return map[string][]string{"reader": {"record:read"}}, nil
}

func TestLiveDiscoveryAccess(t *testing.T) {
	testLiveDiscoveryAccess(t, false, false)
}

func TestLiveDiscoveryPrivateCA(t *testing.T) {
	testLiveDiscoveryAccess(t, true, false)
}

func TestLiveDiscoveryHumanOnly(t *testing.T) {
	testLiveDiscoveryAccess(t, true, true)
}

// Issue separate temporary CA and leaf certificates. Neither the service nor
// the test modifies machine trust or supplies a client certificate.
func liveCertificate(t *testing.T, host string) ([]byte, tls.Certificate) {
	t.Helper()
	rootPub, rootKey, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	before := time.Now().Add(-time.Minute)
	until := before.Add(time.Hour)
	root := &x509.Certificate{
		SerialNumber: big.NewInt(1), NotBefore: before, NotAfter: until,
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign,
	}
	ca, err := x509.CreateCertificate(rand.Reader, root, root, rootPub, rootKey)
	if err != nil {
		t.Fatal(err)
	}
	pub, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	leaf := &x509.Certificate{
		SerialNumber: big.NewInt(2), NotBefore: before, NotAfter: until,
		IPAddresses: []net.IP{net.ParseIP(host)}, KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	cert, err := x509.CreateCertificate(rand.Reader, leaf, root, pub, rootKey)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: ca}), tls.Certificate{Certificate: [][]byte{cert}, PrivateKey: key}
}

func testLiveDiscoveryAccess(t *testing.T, privateCA, humanOnly bool) {
	pub, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal("test key generation failed")
	}
	client := OAuthClient{ID: "reader", Secret: rand.Text() + rand.Text()}
	var live atomic.Value
	var checks, redirects atomic.Int32
	var mode atomic.Int32
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		issuer := "https://" + r.Host
		send := func(data any) { _ = json.NewEncoder(w).Encode(data) }
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			send(Record{"issuer": issuer, "jwks_uri": issuer + "/keys", "introspection_endpoint": issuer + "/check"})
		case "/keys":
			send(Record{"keys": []Record{{"kid": "local", "kty": "OKP", "crv": "Ed25519", "x": base64.RawURLEncoding.EncodeToString(pub)}}})
		case "/check":
			id, secret, ok := r.BasicAuth()
			if !ok || id != client.ID || secret != client.Secret || r.Method != "POST" || r.FormValue("token") == "" {
				w.WriteHeader(401)
				return
			}
			checks.Add(1)
			switch mode.Load() {
			case 1:
				http.Redirect(w, r, issuer+"/other", http.StatusTemporaryRedirect)
			case 2:
				send(Record{"extra": strings.Repeat("a", 262145)})
			case 3:
				w.WriteHeader(503)
			default:
				send(live.Load())
			}
		case "/other":
			redirects.Add(1)
			send(live.Load())
		default:
			w.WriteHeader(404)
		}
	}))
	if privateCA {
		ca, leaf := liveCertificate(t, "127.0.0.1")
		server.Config.ErrorLog = log.New(io.Discard, "", 0)
		server.TLS = &tls.Config{Certificates: []tls.Certificate{leaf}}
		file := filepath.Join(t.TempDir(), "issuer.pem")
		if err := os.WriteFile(file, ca, 0600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("KIMEPOP_OIDC_CA_FILE", file)
	}
	server.StartTLS()
	defer server.Close()
	for key, value := range map[string]string{"AUTH_MODE": "jwt", "OIDC_DISCOVERY": "true", "JWT_ISSUER": server.URL, "JWT_AUDIENCE": "records", "TENANT_ID": "north", "SERVICE_PURPOSE": "sales", "SERVICE_SUBJECTS": "worker",
		"KIMEPOP_OIDC_CLIENT_ID": client.ID, "KIMEPOP_OIDC_CLIENT_SECRET": client.Secret, "KIMEPOP_OIDC_PERMISSIONS": "record:read"} {
		t.Setenv(key, value)
	}
	if humanOnly {
		t.Setenv("KIMEPOP_OIDC_REQUIRE_HUMAN", "true")
	}
	policy, err := LoadDiscoveryPolicy(true, []string{"branch"})
	if err != nil {
		t.Fatal(err)
	}
	transport := server.Client()
	if privateCA {
		transport = policy.ProviderClient()
		if transport == nil {
			t.Fatal("missing dedicated issuer transport")
		}
		// Ordinary discovery must not inherit this service's private trust.
		if _, err := Discover(t.Context(), server.URL, "records", "north", "sales", "worker", nil); err == nil {
			t.Fatal("private issuer leaked into default trust")
		}
	} else if policy.ProviderClient() != nil {
		t.Fatal("unexpected trust override")
	}
	p, err := Discover(t.Context(), server.URL, "records", "north", "sales", "worker", transport)
	if err != nil {
		t.Fatal(err)
	}
	if privateCA {
		if bypass, err := Discover(t.Context(), server.URL, "records", "north", "sales", "worker", server.Client()); err != nil {
			t.Fatal(err)
		} else if _, err = policy.Bind(bypass); err == nil {
			t.Fatal("a different HTTP client bypassed private roots")
		}
	}
	p, err = policy.Bind(p)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	claims := jwt.MapClaims{"iss": server.URL, "sub": "owner", "aud": "records", "principalType": "human",
		"tenantId": "north", "purpose": "sales", "amr": []string{"mfa"}, "jti": rand.Text(), "sid": rand.Text(),
		"exp": now + 300, "iat": now, "permissions": []string{"record:read"}, "tenantRoles": []string{"reader"}, "organizationId": "central", "branch": "north"}
	sign := func(c jwt.MapClaims) string {
		t.Helper()
		raw := jwt.NewWithClaims(jwt.SigningMethodEdDSA, c)
		raw.Header["kid"] = "local"
		raw.Header["typ"] = "at+jwt"
		token, err := raw.SignedString(key)
		if err != nil {
			t.Fatal("test issuer could not sign")
		}
		return token
	}
	update := func(c jwt.MapClaims, changes jwt.MapClaims) {
		data := maps.Clone(c)
		data["active"] = true
		maps.Copy(data, changes)
		live.Store(data)
	}
	db := &liveTenant{}
	auth := Auth{Authority: p, Revocations: db, ActorFields: []string{"branch"}}
	token := sign(claims)
	request := func(allowed bool, expected ...string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/v1/records", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		actor, grants, err := principal(auth, req)
		if (err == nil) != allowed || !slices.Equal(grants, expected) || allowed && actor["userId"] != "owner" {
			t.Fatalf("access mismatch, accepted %v with %d grants", err == nil, len(grants))
		}
	}
	update(claims, nil)
	request(true, "record:read")
	update(claims, jwt.MapClaims{"active": false})
	request(false)
	update(claims, jwt.MapClaims{"permissions": []string{}})
	request(true)
	update(claims, jwt.MapClaims{"tenantRoles": []string{}})
	request(true)
	for field, value := range map[string]any{"retired": true, "enabled": false, "disabled": true, "revoked": true,
		"sub": "peer", "tenantId": "other", "purpose": "other", "organizationId": "other", "branch": "other", "kpTenant": "west",
		"sid": "other", "jti": "other", "amr": []string{"password"}, "principalType": "service", "aud": "elsewhere", "iss": "https://other.invalid"} {
		update(claims, jwt.MapClaims{field: value})
		request(false)
	}
	update(claims, nil)
	for _, m := range []int32{1, 2, 3} {
		mode.Store(m)
		request(false)
	}
	if redirects.Load() != 0 {
		t.Error("introspection followed a redirect")
	}
	mode.Store(0)
	request(true, "record:read")
	db.revoked = true
	request(false)
	db.revoked = false
	if checks.Load() < 5 {
		t.Error("live authorization was cached")
	}
	typePolicy := func(name string, patch jwt.MapClaims, allow bool, want ...string) {
		t.Helper()
		c := maps.Clone(claims)
		maps.Copy(c, patch)
		update(c, nil)
		_, grants, err := p.Verify(sign(c))
		if (err == nil) != allow || !slices.Equal(grants, want) {
			t.Errorf("%s unexpected identity decision", name)
		}
	}
	if humanOnly {
		typePolicy("restricted machine", jwt.MapClaims{"principalType": "service", "sub": "worker"}, false)
	} else {
		typePolicy("allowlisted machine", jwt.MapClaims{"principalType": "service", "sub": "worker"}, true, "record:read")
	}
	typePolicy("reserved machine cannot act as a human", jwt.MapClaims{"principalType": "human", "sub": "worker"}, false)
	typePolicy("excess machine permission", jwt.MapClaims{"principalType": "service", "sub": "worker", "permissions": []string{"record:read", "*"}}, false)
	typePolicy("unrecognized machine", jwt.MapClaims{"principalType": "service", "sub": "unknown"}, false)
	typePolicy("wrong tenant alias", jwt.MapClaims{"tenant": "south"}, false)
	typePolicy("wrong organization alias", jwt.MapClaims{"organization": "west"}, false)
	typePolicy("multiple resource audiences", jwt.MapClaims{"aud": []string{"records", "other"}}, false)
	typePolicy("business permission only", jwt.MapClaims{"permissions": []string{"role:finance", "record:read", "workflow:human", "record:create", "*"}}, true, "record:read")
	typePolicy("no scope amplification", jwt.MapClaims{"permissions": []string{}, "scope": "record:read"}, true)
	if _, _, err := p.BeginSignIn(client, "https://app.example.invalid/callback", "openid", ""); err == nil {
		t.Fatal("browser flow without explicit registration")
	}
}

func TestLiveDiscoveryCAFile(t *testing.T) {
	t.Setenv("OIDC_DISCOVERY", "true")
	t.Setenv("AUTH_MODE", "jwt")
	t.Setenv("JWT_ISSUER", "https://issuer.example.invalid")
	t.Setenv("JWT_AUDIENCE", "records")
	t.Setenv("TENANT_ID", "north")
	t.Setenv("SERVICE_PURPOSE", "sales")
	ca, leaf := liveCertificate(t, "127.0.0.2")
	dir := t.TempDir()
	file := filepath.Join(dir, "issuer.pem")
	write := func(data []byte) {
		t.Helper()
		if err := os.WriteFile(file, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(ca)
	t.Setenv("KIMEPOP_OIDC_CA_FILE", file)
	if _, err := LoadDiscoveryPolicy(true, nil); err == nil {
		t.Fatal("CA file alone activated the profile")
	}
	t.Setenv("KIMEPOP_OIDC_CLIENT_ID", "reader")
	t.Setenv("KIMEPOP_OIDC_CLIENT_SECRET", rand.Text()+rand.Text())
	t.Setenv("KIMEPOP_OIDC_PERMISSIONS", "record:read")
	if _, err := LoadDiscoveryPolicy(false, nil); err == nil {
		t.Fatal("private provider enabled in standard mode")
	}
	policy, err := LoadDiscoveryPolicy(true, nil)
	if err != nil {
		t.Fatal(err)
	}
	client := policy.ProviderClient()
	cfg := client.Transport.(*http.Transport).TLSClientConfig
	expected := x509.NewCertPool()
	if !expected.AppendCertsFromPEM(ca) {
		t.Fatal("could not load the test issuer root")
	}
	if cfg.RootCAs == nil || !cfg.RootCAs.Equal(expected) || cfg.MinVersion != tls.VersionTLS13 || len(cfg.Certificates) != 0 || cfg.GetClientCertificate != nil {
		t.Fatal("transport leaked global trust or service TLS credentials")
	}
	checkDenied := func(leaf tls.Certificate) {
		t.Helper()
		server := httptest.NewUnstartedServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
			t.Error("untrusted server reached")
		}))
		server.Config.ErrorLog = log.New(io.Discard, "", 0)
		server.TLS = &tls.Config{Certificates: []tls.Certificate{leaf}}
		server.StartTLS()
		defer server.Close()
		if res, err := client.Get(server.URL); err == nil {
			res.Body.Close()
			t.Fatal("untrusted certificate accepted")
		}
	}
	checkDenied(leaf) // valid private issuer, different IP address
	_, other := liveCertificate(t, "127.0.0.1")
	checkDenied(other) // correct address, different CA
	for name, data := range map[string][]byte{
		"empty": nil, "garbage": []byte("bad data"), "large": []byte(strings.Repeat(" ", 65537) + string(ca)),
		"comment": []byte("untrusted annotation\n" + string(ca)), "trailing": []byte(string(ca) + "other"),
		"multiple": []byte(string(ca) + string(ca)), "invalid": pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: []byte("bad")}),
		"leaf": pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: leaf.Certificate[0]}),
	} {
		write(data)
		if _, err := LoadDiscoveryPolicy(true, nil); err == nil {
			t.Errorf("accepted %s certificate file", name)
		}
	}
	write(ca)
	link := filepath.Join(dir, "alias.pem")
	if err := os.Symlink(file, link); err == nil {
		t.Setenv("KIMEPOP_OIDC_CA_FILE", link)
		if _, err := LoadDiscoveryPolicy(true, nil); err == nil {
			t.Error("accepted certificate symlink")
		}
	}
}

func TestLiveDiscoverySettings(t *testing.T) {
	for _, key := range []string{"KIMEPOP_OIDC_CLIENT_ID", "KIMEPOP_OIDC_CLIENT_SECRET", "KIMEPOP_OIDC_PERMISSIONS", "KIMEPOP_OIDC_REDIRECT_URI", "KIMEPOP_OIDC_CA_FILE"} {
		t.Setenv(key, "")
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("OIDC_DISCOVERY", "true")
	if policy, err := LoadDiscoveryPolicy(true, nil); err != nil || policy != nil {
		t.Fatal("ordinary discovery changed")
	}
	for key, value := range map[string]string{"AUTH_MODE": "jwt", "JWT_ISSUER": "https://issuer.example.invalid", "JWT_AUDIENCE": "records", "TENANT_ID": "north", "SERVICE_PURPOSE": "sales", "SERVICE_SUBJECTS": "worker",
		"KIMEPOP_OIDC_CLIENT_ID": "reader", "KIMEPOP_OIDC_CLIENT_SECRET": rand.Text() + rand.Text(), "KIMEPOP_OIDC_PERMISSIONS": "record:read"} {
		t.Setenv(key, value)
	}
	if _, err := LoadDiscoveryPolicy(false, nil); err == nil {
		t.Fatal("standard profile accepted enterprise authorization")
	}
	if p, err := LoadDiscoveryPolicy(true, nil); err != nil || p == nil {
		t.Fatal("valid strict profile refused")
	}
	for key, values := range map[string][]string{
		"AUTH_MODE": {"dev"}, "OIDC_DISCOVERY": {"false", "typo"}, "JWT_SECRET": {"conflict"}, "KIMEPOP_API_KEYS": {"{}"},
		"KIMEPOP_WORKLOAD_ISSUERS": {"[]"}, "KIMEPOP_TENANT_MODE": {"isolated"}, "KIMEPOP_ACCOUNT_POLICY": {"{}"},
		"KIMEPOP_OIDC_CLIENT_ID": {"", "records"}, "KIMEPOP_OIDC_CLIENT_SECRET": {"", "short"},
		"JWT_ISSUER":                 {"http://insecure.invalid", "https://*.example.invalid", "https://issuer.invalid/?q=1"},
		"KIMEPOP_OIDC_REDIRECT_URI":  {"http://app.invalid", "https://*.example.invalid/path"},
		"KIMEPOP_OIDC_CA_FILE":       {"", "relative.pem", t.TempDir(), filepath.Join(t.TempDir(), "absent")},
		"KIMEPOP_OIDC_REQUIRE_HUMAN": {"", "false", "1", "yes"},
		"KIMEPOP_OIDC_PERMISSIONS":   {"", "role:finance", "user:read", "claim:*", "record:read record:read", "workflow:human"},
		"JWT_AUDIENCE":               {"*"}, "SERVICE_SUBJECTS": {"worker worker", "*"},
	} {
		for _, value := range values {
			t.Run(key, func(t *testing.T) {
				t.Setenv(key, value)
				if _, err := LoadDiscoveryPolicy(true, nil); err == nil {
					t.Fatal("invalid profile accepted")
				}
			})
		}
	}
}
