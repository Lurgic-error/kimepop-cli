package core

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"maps"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestEnterpriseIdentity(t *testing.T) {
	pub, key, _ := ed25519.GenerateKey(nil)
	other, oldKey, _ := ed25519.GenerateKey(nil)
	keys, _ := json.Marshal(map[string]string{"current": base64.RawURLEncoding.EncodeToString(pub), "previous": base64.RawURLEncoding.EncodeToString(other)})
	auth := Auth{Issuer: "authority", Audience: "pricing", ActorFields: []string{"region"}}
	var err error
	auth.Authority, err = identity.NewAuthority(auth.Issuer, auth.Audience, "north", "regulation", "billing", keys)
	if err != nil {
		t.Fatal(err)
	}
	dbfile := filepath.Join(t.TempDir(), "tenant.db")
	db, err := store.Open(t.Context(), "sqlite", dbfile, nil, store.WithScope("north", "pricing"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, options := range [][]store.Option{nil, {store.WithScope("south", "pricing")}, {store.WithScope("north", "billing")}} {
		if other, err := store.Open(t.Context(), "sqlite", dbfile, nil, options...); err == nil {
			other.Close()
			t.Fatal("incorrect service or tenant reused database")
		}
	}
	var m Module
	m.Key = "price"
	m.ID = "priceId"
	m.Display = []string{"name"}
	m.Path = "/api/v1/prices"
	m.Fields = map[string]schema.Field{"name": {Type: "string", Required: true}}
	m.CustomActions = map[string]schema.Action{"approve": {Target: "record"}}
	m.Validate = func(Record) error { return nil }
	m.Apply = func(string, Record, Record, Record) error { return nil }
	m.Authorize = func(actor Record, _ string, _ Record) bool {
		return actor["region"] == "east" && actor["purpose"] == "regulation" && actor["tenantId"] == "north"
	}
	m.Routes = []schema.Route{{Method: "GET", Action: "list", Path: m.Path, Permission: "price:read"}, {Method: "POST", Action: "create", Path: m.Path, Permission: "price:create", Event: "PRICE_CREATED"}, {Method: "PATCH", Action: "approve", Path: m.Path + "/{priceId}/approve", Permission: "price:approve", Event: "PRICE_APPROVED"}}
	m.CustomActions["preview"] = schema.Action{Target: "query"}
	m.CustomActions["copy"] = schema.Action{Target: "collection"}
	m.Routes = append(m.Routes,
		schema.Route{Method: "GET", Path: m.Path + "/preview", Action: "preview", Permission: "price:preview"},
		schema.Route{Method: "POST", Path: m.Path + "/copy", Action: "copy", Permission: "price:copy", Event: "PRICE_COPIED"},
		schema.Route{Method: "GET", Path: m.Path + "/unlicensed", Action: "preview"},
	)
	m.Hooks = map[string]ActionHook{
		"preview": func(c *ActionContext) error {
			if _, _, err := c.ListPage("price", nil, 1, 1); err != nil {
				return err
			}
			_, err := c.List("price", nil)
			return err
		},
		"copy": func(c *ActionContext) error {
			_, err := c.Call("price", "create", "", Record{"name": "copy"})
			return err
		},
	}
	now := time.Now().Unix()
	claims := jwt.MapClaims{"sub": "user", "jti": "token1", "principalType": "human", "amr": []string{"mfa"}, "tenantId": "north", "purpose": "regulation", "region": "east", "iss": "authority", "aud": "pricing", "iat": now, "exp": now + 300, "permissions": []string{"price:read", "price:create", "price:approve"}}
	handler := Handler(db, []Module{m}, auth, nil)
	call := func(method, path, body string, patch jwt.MapClaims, kid string, private ed25519.PrivateKey, status int) Record {
		t.Helper()
		c := maps.Clone(claims)
		maps.Copy(c, patch)
		token := jwt.NewWithClaims(jwt.SigningMethodEdDSA, c)
		token.Header["kid"] = kid
		signed, err := token.SignedString(private)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, m.Path+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+signed)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != status {
			t.Errorf("%s %s: got %d want %d", method, path, w.Code, status)
		}
		if w.Code == 404 {
			return nil
		}
		var result Record
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	for name, patch := range map[string]jwt.MapClaims{"mfa": {"amr": []string{"pwd"}}, "issuer": {"iss": "another"}, "audience": {"aud": "billing"}, "tenant": {"tenantId": "south"}, "purpose": {"purpose": "advertising"}, "conflicting principal": {"userId": "other"}, "missing subject": {"sub": ""}, "token id": {"jti": ""}, "service": {"principalType": "service", "sub": "unknown"}, "agent": {"principalType": "ai"}, "long lifetime": {"exp": now + 1000}, "missing issue time": {"iat": nil}, "wrong grants": {"permissions": []any{"*", false}}} {
		t.Run(name, func(t *testing.T) { call("GET", "", "", patch, "current", key, 401) })
	}
	call("GET", "", "", nil, "previous", oldKey, 200)
	call("GET", "", "", nil, "retired", oldKey, 401)
	call("GET", "", "", nil, "current", oldKey, 401)
	call("GET", "/unlicensed", "", nil, "current", key, 404)
	call("GET", "/preview", "", jwt.MapClaims{"permissions": []string{"price:preview"}}, "current", key, 403)
	call("GET", "/preview", "", jwt.MapClaims{"permissions": []string{"price:preview", "price:read"}}, "current", key, 200)
	call("POST", "/copy", "{}", jwt.MapClaims{"permissions": []string{"price:copy"}}, "current", key, 403)
	call("POST", "/copy", "{}", jwt.MapClaims{"permissions": []string{"price:copy", "price:create"}}, "current", key, 200)
	machine := jwt.MapClaims{"principalType": "service", "sub": "billing", "amr": nil}
	call("GET", "", "", machine, "current", key, 200)
	machine["permissions"] = []string{"*"}
	call("GET", "", "", machine, "current", key, 403)
	machine["permissions"] = []string{"price:approve"}
	created := call("POST", "", `{"name":"rate"}`, nil, "current", key, 201)
	if t.Failed() {
		return
	}
	path := "/" + created["data"].(Record)["priceId"].(string) + "/approve"
	call("PATCH", path, "{}", nil, "current", key, 403)
	call("PATCH", path, "{}", machine, "current", key, 403)
	call("PATCH", path, "{}", jwt.MapClaims{"sub": "reviewer"}, "current", key, 200)
	if err := db.Revoke(t.Context(), "token1", time.Unix(now+300, 0)); err != nil {
		t.Fatal(err)
	}
	call("GET", "", "", nil, "current", key, 401)
	call("GET", "", "", jwt.MapClaims{"jti": "token2"}, "current", key, 200)
	if err := db.ConfigureTenant(t.Context(), []byte(`{"tenant":"north","service":"pricing","operator":"admin","reason":"CASE-138","version":1,"state":"active","roles":{"viewer":["price:read"]}}`)); err != nil {
		t.Fatal(err)
	}
	viewer := jwt.MapClaims{"jti": "token2", "tenantRoles": []string{"viewer"}}
	call("GET", "", "", viewer, "current", key, 200)
	call("POST", "", `{"name":"example"}`, viewer, "current", key, 403)
	for _, roles := range []any{nil, "viewer", []string{"unknown"}, []any{"viewer", false}} {
		call("GET", "", "", jwt.MapClaims{"jti": "token2", "tenantRoles": roles}, "current", key, 403)
	}
	viewer["permissions"] = []string{"price:create"}
	call("GET", "", "", viewer, "current", key, 403)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	call("GET", "", "", nil, "current", key, 401)
}
