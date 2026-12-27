package core

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"github.com/golang-jwt/jwt/v5"
)

func TestBrokerSignIn(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	const callback = "https://app.example.org/finish"
	var issuer string
	var requests sync.Map
	sign := func(typ string, c jwt.MapClaims) string {
		token := jwt.NewWithClaims(jwt.SigningMethodEdDSA, c)
		token.Header["kid"] = "a"
		token.Header["typ"] = typ
		s, err := token.SignedString(priv)
		if err != nil {
			t.Error(err)
		}
		return s
	}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		send := func(v any) { json.NewEncoder(w).Encode(v) }
		switch r.URL.Path {
		case "/realms/sales/.well-known/openid-configuration":
			send(Record{"issuer": issuer, "jwks_uri": issuer + "/keys", "authorization_endpoint": issuer + "/login", "token_endpoint": issuer + "/token", "end_session_endpoint": issuer + "/logout"})
		case "/realms/sales/keys":
			send(Record{"keys": []Record{{"kid": "a", "kty": "OKP", "crv": "Ed25519", "x": base64.RawURLEncoding.EncodeToString(pub)}}})
		case "/realms/sales/token":
			id, secret, ok := r.BasicAuth()
			code := r.FormValue("code")
			v, exists := requests.LoadAndDelete(code)
			if !ok || id != "client" || secret != "synthetic" || !exists || r.FormValue("grant_type") != "authorization_code" || r.FormValue("redirect_uri") != callback {
				w.WriteHeader(400)
				return
			}
			requested := v.(url.Values)
			challenge := sha256.Sum256([]byte(r.FormValue("code_verifier")))
			if requested.Get("code_challenge") != base64.RawURLEncoding.EncodeToString(challenge[:]) {
				w.WriteHeader(400)
				return
			}
			now := time.Now().Unix()
			c := jwt.MapClaims{"iss": issuer, "sub": "p1", "aud": "client", "iat": now, "exp": now + 240, "nonce": requested.Get("nonce"), "sid": "s1", "amr": []string{"mfa"}, "identity_provider": "partners", "identity_provider_protocol": "saml"}
			switch code {
			case "nonce":
				c["nonce"] = "other"
			case "aud":
				c["aud"] = "other"
			case "idp":
				c["identity_provider"] = "other"
			case "protocol":
				c["identity_provider_protocol"] = "other"
			case "sub":
				c["sub"] = "other"
			case "sid":
				c["sid"] = "other"
			case "azp":
				c["azp"] = "other"
			case "hash":
				c["at_hash"] = "invalid"
			}
			access := sign("at+jwt", jwt.MapClaims{"iss": issuer, "aud": "sales", "sub": "p1", "principalType": "human", "purpose": "billing", "tenantId": "north", "jti": "t1", "iat": now, "exp": now + 240, "sid": "s1", "amr": []string{"mfa"}})
			send(Record{"id_token": sign("JWT", c), "access_token": access, "expires_in": 240, "token_type": "Bearer"})
		default:
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	issuer = server.URL + "/realms/sales"
	p, err := Discover(t.Context(), issuer, "sales", "north", "billing", "", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	client := OAuthClient{ID: "client", Secret: "synthetic"}
	if _, _, err := p.BeginSignIn(client, "http://app.example.org", "", ""); err == nil {
		t.Fatal("plaintext callback")
	}
	for _, code := range []string{"state", "nonce", "aud", "azp", "sub", "sid", "hash", "idp", "protocol", "issuer", "ok"} {
		flow, start, err := p.BeginSignIn(client, callback, "openid profile", "partners")
		if err != nil {
			t.Fatal(err)
		}
		u, _ := url.Parse(start)
		q := u.Query()
		if u.Path != "/realms/sales/login" || q.Get("kc_idp_hint") != "partners" || q.Get("code_challenge_method") != "S256" || q.Get("state") == "" || q.Get("nonce") == "" || strings.Contains(start, client.Secret) {
			t.Fatal("invalid authorization request")
		}
		requests.Store(code, q)
		response := url.Values{"state": {q.Get("state")}, "code": {code}, "iss": {issuer}}
		if code == "state" {
			response.Set("state", "other")
		}
		if code == "issuer" {
			response.Set("iss", "https://other.invalid")
		}
		session, err := flow.Complete(t.Context(), response)
		if _, err := flow.Complete(t.Context(), response); err == nil {
			t.Fatal("reused request")
		}
		if (err == nil) != (code == "ok") {
			t.Fatal(code, err)
		}
		if err != nil {
			continue
		}
		if session.Subject != "p1" || session.AccessToken == "" {
			t.Fatal("missing session")
		}
		db, err := store.Open(t.Context(), "sqlite", ":memory:", nil, store.WithScope("north", "sales"), store.WithOutbox)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		auth := Auth{Issuer: issuer, Audience: "sales", Authority: p.Authority, Revocations: db}
		req := httptest.NewRequest("GET", "/", nil)
		req.Header.Set("Authorization", "Bearer "+session.AccessToken)
		if _, _, err := principal(auth, req); err != nil {
			t.Fatal(err)
		}
		other := sign("at+jwt", jwt.MapClaims{"iss": issuer, "aud": "sales", "sub": "p1", "principalType": "human", "purpose": "billing", "tenantId": "north", "jti": "t2", "iat": time.Now().Unix(), "exp": time.Now().Unix() + 240, "sid": "s1", "amr": []string{"mfa"}})
		second := req.Clone(t.Context())
		second.Header.Set("Authorization", "Bearer "+other)
		if _, _, err := principal(auth, second); err != nil {
			t.Fatal(err)
		}
		end, err := session.SignOut(t.Context(), db, "https://app.example.org/signed-out")
		if err != nil || !strings.HasPrefix(end, issuer+"/logout?") || strings.Contains(end, session.AccessToken) || !strings.Contains(end, "client_id=client") {
			t.Fatal("logout failed")
		}
		if _, _, err := principal(auth, req); err == nil {
			t.Fatal("access after logout")
		}
		now := time.Now().Unix()
		logout := jwt.MapClaims{"iss": issuer, "aud": "client", "iat": now, "exp": now + 120, "sid": "s1", "jti": "event1", "events": map[string]any{"http://schemas.openid.net/event/backchannel-logout": map[string]any{}}}
		if err := p.AcceptLogout(t.Context(), db, "client", sign("JWT", logout)); err == nil {
			t.Fatal("accepted wrong token type")
		}
		for field, bad := range map[string]any{"events": nil, "sid": "", "aud": "unknown", "nonce": "", "iat": now - 600} {
			copy := maps.Clone(logout)
			copy[field] = bad
			if err := p.AcceptLogout(t.Context(), db, "client", sign("logout+jwt", copy)); err == nil {
				t.Fatal("accepted bad", field)
			}
		}
		if _, _, err := principal(auth, second); err != nil {
			t.Fatal("bad logout affected a live session")
		}
		for range 2 {
			if err := p.AcceptLogout(t.Context(), db, "client", sign("logout+jwt", logout)); err != nil {
				t.Fatal(err)
			}
		}
		if _, _, err := principal(auth, second); err == nil {
			t.Fatal("second token survived backchannel logout")
		}

	}
}
