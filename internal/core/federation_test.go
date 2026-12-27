package core

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func TestWorkloadFederation(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	const directory = "f1bb2244-1144-44dd-8833-123456abcdef"
	const realm = "/realms/production"
	const entra = "/" + directory + "/v2.0"
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		issuer := "https://" + r.Host
		switch r.URL.Path {
		case realm + "/.well-known/openid-configuration", entra + "/.well-known/openid-configuration":
			json.NewEncoder(w).Encode(map[string]string{"issuer": issuer + strings.TrimSuffix(r.URL.Path, "/.well-known/openid-configuration"), "jwks_uri": issuer + "/keys"})
		case "/keys":
			json.NewEncoder(w).Encode(map[string]any{"keys": []any{map[string]string{"kid": "primary", "kty": "RSA", "n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()), "e": "AQAB"}}})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	first, second := server.URL+realm, server.URL+entra
	config := `[{"kind":"keycloak","issuer":"` + first + `","audience":"inventory","bindings":[{"subject":"abc","client":"robot","service":"reader","roles":{"view":"stock:read"}}]},{"kind":"entra","issuer":"` + second + `","audience":"inventory","bindings":[{"subject":"abc","client":"worker","service":"processor","roles":{"edit":"stock:update"}}]}]`
	discover := func(raw string) (*Federation, error) {
		return DiscoverFederation(t.Context(), first, "inventory", "north", "fulfillment", "reader processor", raw, server.Client())
	}
	f, err := discover(config)
	if err != nil {
		t.Fatal(err)
	}
	if tenant, aud := f.Scope(); tenant != "north" || aud != "inventory" {
		t.Fatal("lost scope")
	}
	for _, invalid := range []string{"[]", "null", "[", strings.Replace(config, "reader", "other", 1), strings.Replace(config, "processor", "reader", 1), strings.Replace(config, "view", "*", 1), strings.Replace(config, "stock:read", "*", 1), strings.Replace(config, "keycloak", "unknown", 1), strings.Replace(config, first, second, 1), strings.Replace(config, second, first, 1), strings.Replace(config, "issuer", "iss", 1), strings.Replace(config, "issuer\":", "\"oops\":", 1), strings.Replace(config, directory, "common", 1)} {
		if _, err := discover(invalid); err == nil {
			t.Fatalf("accepted invalid configuration %s", invalid)
		}
	}
	now := time.Now().Unix()
	base := jwt.MapClaims{"iat": now, "exp": now + 300, "aud": "inventory", "sub": "abc", "permissions": []string{"*"}, "principalType": "human", "branch": "admin"}
	var previous string
	for _, tc := range []struct {
		name, actor, grant string
		fields             jwt.MapClaims
		bad                []jwt.MapClaims
	}{
		{"keycloak", "reader", "stock:read", jwt.MapClaims{"iss": first, "azp": "robot", "typ": "Bearer", "jti": "token", "resource_access": map[string]any{"inventory": map[string]any{"roles": []string{"view", "edit"}}}}, []jwt.MapClaims{{"typ": "ID"}, {"jti": ""}, {"resource_access": map[string]any{"other": map[string]any{"roles": []string{"view"}}}}}},
		{"entra", "processor", "stock:update", jwt.MapClaims{"iss": second, "azp": "worker", "tid": directory, "ver": "2.0", "uti": "token", "idtyp": "app", "roles": []string{"edit", "view"}}, []jwt.MapClaims{{"tid": "other"}, {"idtyp": "user"}, {"uti": ""}, {"ver": "1.0"}, {"scp": "stock:update"}, {"roles": []string{"view"}}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			check := func(changes jwt.MapClaims, ok bool) {
				t.Helper()
				claims := maps.Clone(base)
				maps.Copy(claims, tc.fields)
				maps.Copy(claims, changes)
				token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
				token.Header["kid"] = "primary"
				raw, err := token.SignedString(key)
				if err != nil {
					t.Fatal(err)
				}
				actor, grants, err := f.VerifyContext(t.Context(), raw)
				if !ok {
					if err == nil {
						t.Fatalf("accepted %v", changes)
					}
					return
				}
				if err != nil || actor["userId"] != tc.actor || actor["branch"] != nil || actor["principalType"] != "service" || actor["purpose"] != "fulfillment" || actor["tenantId"] != "north" || len(grants) != 1 || grants[0] != tc.grant {
					t.Fatal("incorrect binding", err, actor, grants)
				}
				if id, _ := actor["jti"].(string); id == "" || id == previous {
					t.Fatal("revocation collision")
				} else {
					previous = id
				}
			}
			check(nil, true)
			for _, bad := range append(tc.bad, jwt.MapClaims{"sub": "other"}, jwt.MapClaims{"azp": "other"}, jwt.MapClaims{"iss": "https://unknown.invalid"}, jwt.MapClaims{"tenantId": "west"}, jwt.MapClaims{"purpose": "other"}, jwt.MapClaims{"aud": "other"}, jwt.MapClaims{"exp": now + 36000}, jwt.MapClaims{"exp": now - 1}) {
				check(bad, false)
			}
		})
	}
	if _, _, err := f.VerifyContext(t.Context(), "bad"); err == nil {
		t.Fatal("unsigned")
	}
}
