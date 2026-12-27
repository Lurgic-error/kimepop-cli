package core

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"github.com/golang-jwt/jwt/v5"
)

func TestPrivateRevalidation(t *testing.T) {
	t.Setenv("KIMEPOP_PRIVATE_CACHE", "true")
	pub, key, _ := ed25519.GenerateKey(nil)
	keys, _ := json.Marshal(map[string]string{"current": base64.RawURLEncoding.EncodeToString(pub)})
	var m Module
	m.Key, m.ID, m.Path, m.Enterprise = "ticket", "ticketId", "/api/v1/tickets", true
	m.Authorize = func(Record, string, Record) bool { return true }
	m.Validate = func(Record) error { return nil }
	m.Fields = map[string]schema.Field{"name": {Type: "string"}}
	for action, method := range map[string]string{"find": "GET", "update": "PATCH"} {
		m.Routes = append(m.Routes, schema.Route{Action: action, Path: m.Path + "/{ticketId}", Method: method, Permission: "ticket:" + action})
	}
	type call func(int, string, string, string, ...string) string
	bind := func(tenant string) call {
		auth := Auth{Issuer: "authority", Audience: "pricing"}
		var err error
		auth.Authority, err = identity.NewAuthority(auth.Issuer, auth.Audience, tenant, "regulation", "", keys)
		if err != nil {
			t.Fatal(err)
		}
		db, err := store.Open(t.Context(), "sqlite", ":memory:", nil, store.WithScope(tenant, "pricing"), store.WithOutbox)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
		if err = db.Transaction(t.Context(), func(tx app.Tx) error {
			return tx.Save(m.Key, "id", 1, Record{"ticketId": "id", "name": "same", "version": 1})
		}); err != nil {
			t.Fatal(err)
		}
		h := Handler(db, []Module{m}, auth, nil)
		return func(want int, who, method, tag string, grants ...string) string {
			t.Helper()
			now := time.Now().Unix()
			token := jwt.NewWithClaims(jwt.SigningMethodEdDSA, jwt.MapClaims{"sub": who, "jti": "id", "principalType": "human", "amr": []string{"mfa"}, "tenantId": tenant, "purpose": "regulation", "iss": "authority", "aud": "pricing", "iat": now, "exp": now + 300, "permissions": grants})
			token.Header["kid"] = "current"
			raw, err := token.SignedString(key)
			if err != nil {
				t.Fatal(err)
			}
			r := httptest.NewRequest(method, m.Path+"/id", strings.NewReader(`{"name":"changed"}`))
			r.Header.Set("Authorization", "Bearer "+raw)
			if tag != "" {
				if method == "GET" {
					r.Header.Set("If-None-Match", tag)
				} else {
					r.Header.Set("If-Match", tag)
				}
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != want {
				t.Fatalf("got %d want %d", w.Code, want)
			}
			if method == "GET" && want < 400 {
				if w.Header().Get("Cache-Control") != "private, no-cache" || !strings.Contains(strings.Join(w.Header().Values("Vary"), ","), "Authorization") {
					t.Fatal("missing revalidation policy")
				}
			} else if w.Header().Get("Cache-Control") != "no-store" {
				t.Fatal("write or denial cacheable")
			}
			return w.Header().Get("ETag")
		}
	}
	north, south := bind("north"), bind("south")
	read, write := "ticket:find", "ticket:update"
	etag := north(200, "agent", "GET", "", read, write)
	if etag == "" {
		t.Fatal("missing tag")
	}
	north(304, "agent", "GET", etag, write, read)
	north(200, "agent", "GET", etag, read)
	north(200, "peer", "GET", etag, read, write)
	north(403, "agent", "GET", etag, write)
	south(200, "agent", "GET", etag, read, write)
	south(412, "agent", "PATCH", etag, read, write)
	north(200, "agent", "PATCH", etag, read, write)
	north(200, "agent", "GET", etag, read, write)
}
