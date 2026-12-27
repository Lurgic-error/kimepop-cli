package core

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"github.com/golang-jwt/jwt/v5"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestDiscoveryAndRotation(t *testing.T) {
	first, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	second, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	var issuer string
	var current = first
	kid := "initial"
	broken := false
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			url := issuer + "/keys"
			if broken {
				url = "http://invalid.test/keys"
			}
			json.NewEncoder(w).Encode(map[string]any{"issuer": issuer, "jwks_uri": url, "token_endpoint": issuer + "/token", "introspection_endpoint": issuer + "/check"})
		case "/keys":
			json.NewEncoder(w).Encode(map[string]any{"keys": []any{map[string]string{"kty": "RSA", "alg": "RS256", "use": "sig", "kid": kid, "n": base64.RawURLEncoding.EncodeToString(current.PublicKey.N.Bytes()), "e": "AQAB"}}})
		case "/token", "/check":
			id, secret, ok := r.BasicAuth()
			if !ok || id != "sample" || secret != "fixture" {
				w.WriteHeader(401)
				return
			}
			if r.FormValue("grant_type") == "client_credentials" && r.FormValue("scope") == "shop:read" {
				json.NewEncoder(w).Encode(map[string]any{"access_token": "synthetic", "token_type": "Bearer", "expires_in": 300})
			} else {
				json.NewEncoder(w).Encode(map[string]any{"active": r.FormValue("token") == "synthetic", "sub": "app", "iss": issuer, "aud": "sales", "exp": time.Now().Add(5 * time.Minute).Unix()})
			}
		default:
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	issuer = server.URL
	discover := func() (*Provider, error) {
		return Discover(t.Context(), issuer, "sales", "north", "billing", "app", server.Client())
	}
	auth, err := discover()
	if err != nil {
		t.Fatal(err)
	}
	sign := func(key *rsa.PrivateKey, id, kind, tenant, typ string) string {
		now := time.Now()
		raw := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{"jti": "nonce", "iat": now.Unix(), "exp": now.Add(time.Minute).Unix(), "sub": "app", "iss": issuer, "aud": "sales", "principalType": kind, "tenantId": tenant, "purpose": "billing", "scope": "shop:read"})
		raw.Header["kid"] = id
		raw.Header["typ"] = typ
		token, err := raw.SignedString(key)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	initial := sign(first, "initial", "service", "north", "at+jwt")
	check := func(raw string, allow bool) {
		t.Helper()
		actor, grants, err := auth.VerifyContext(t.Context(), raw)
		if (err == nil) != allow || allow && (actor["userId"] != "app" || len(grants) != 1 || grants[0] != "shop:read") {
			t.Fatal("invalid verification", err, allow)
		}
	}
	check(initial, true)
	check(sign(second, "initial", "service", "north", "at+jwt"), false)
	check(sign(first, "initial", "human", "north", "at+jwt"), false)
	check(sign(first, "initial", "service", "south", "at+jwt"), false)
	check(sign(first, "initial", "service", "north", "JWT"), false)
	current = second
	kid = "rotated"
	auth.provider.expires = time.Time{}
	check(sign(second, kid, "service", "north", "at+jwt"), true)
	check(initial, false)
	c := OAuthClient{ID: "sample", Secret: "fixture"}
	token, err := auth.ClientCredentials(t.Context(), c, "shop:read")
	if err != nil || token != "synthetic" {
		t.Fatal(err)
	}
	if sub, err := auth.Introspect(t.Context(), c, token); err != nil || sub != "app" {
		t.Fatal(err)
	}
	if _, err = auth.Introspect(t.Context(), c, "expired"); err == nil {
		t.Fatal("inactive")
	}
	broken = true
	if _, err = discover(); err == nil {
		t.Fatal("untrusted keys endpoint")
	}
	if _, err = Discover(t.Context(), "http://invalid.test", "x", "t", "p", "", nil); err == nil {
		t.Fatal("insecure issuer")
	}
}

func TestProviderFailures(t *testing.T) {
	ctx := t.Context()
	var issuer string
	responses := make(chan string, 64)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/.well-known/openid-configuration" {
			json.NewEncoder(w).Encode(map[string]string{"issuer": issuer, "jwks_uri": issuer + "/keys"})
			return
		}
		select {
		case raw := <-responses:
			if raw == "redirect" {
				http.Redirect(w, r, issuer+"/secret", http.StatusFound)
				return
			}
			w.Write([]byte(raw))
		default:
			t.Error("unexpected key refresh")
			w.WriteHeader(503)
		}
	}))
	defer server.Close()
	issuer = server.URL
	if _, err := Discover(ctx, issuer, "", "north", "billing", "", server.Client()); err == nil {
		t.Fatal("empty audience")
	}
	for _, set := range []string{"redirect", `{}`, `{"keys":[{"kid":"k","kty":"OKP","x":"invalid"}]}`, `{"keys":[{"kty":"RSA","kid":"k","n":"small"}]}`, `{"keys":[{"use":"enc"}]}`, `{"keys":[{"kid":""}]}`} {
		responses <- set
		if _, err := Discover(ctx, issuer, "sales", "north", "billing", "", server.Client()); err == nil {
			t.Fatal("invalid key set")
		}
	}
	responses <- `{"keys":[{"kid":"test","kty":"OKP","crv":"Ed25519","x":"` + base64.RawURLEncoding.EncodeToString(make([]byte, 32)) + `"}]}`
	authority, err := Discover(ctx, issuer, "sales", "north", "billing", "", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	empty := new(Provider)
	client := OAuthClient{}
	for _, auth := range []*Provider{empty, authority} {
		if _, err = auth.ClientCredentials(ctx, client, ""); err == nil {
			t.Fatal("unavailable grant")
		}
		if _, err = auth.Introspect(ctx, client, "token"); err == nil {
			t.Fatal("unavailable introspection")
		}
	}
	p := authority.provider
	if p.request(ctx, issuer, client, map[string][]string{}, nil) == nil || p.request(ctx, "\n", client, nil, nil) == nil {
		t.Fatal("bad credentials")
	}
	authority.provider.expires = time.Time{}
	responses <- "{}"
	if _, err = p.Key(ctx, "test"); err == nil {
		t.Fatal("expired keys")
	}
	if _, err = p.Key(ctx, "test"); err == nil {
		t.Fatal("expired key reused during outage")
	}
	server.Close()
	if _, err = Discover(ctx, issuer, "sales", "north", "billing", "", server.Client()); err == nil {
		t.Fatal("offline provider")
	}
}
