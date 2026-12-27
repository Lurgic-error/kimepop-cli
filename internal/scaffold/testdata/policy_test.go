package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"kimepop.local/inventory/internal/identity"
	"net/http/httptest"
	"strings"
	"testing"

	"kimepop.local/inventory/internal/core"
	"kimepop.local/inventory/internal/modules"
	"kimepop.local/inventory/internal/store"
)

func TestPricePolicy(t *testing.T) {
	db, err := store.Open(t.Context(), "sqlite", ":memory:", modules.All, store.WithScope("tenant", "pricing"), store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	pub, priv, _ := ed25519.GenerateKey(nil)
	keys, _ := json.Marshal(map[string]string{"current": base64.RawURLEncoding.EncodeToString(pub)})
	authority, err := identity.NewAuthority("authority", "pricing", "tenant", "review", "", keys)
	if err != nil {
		t.Fatal(err)
	}
	auth := core.Auth{Authority: authority, ActorFields: []string{"office"}}
	h := core.Handler(db, modules.All, auth, modules.OpenAPI)
	for _, tc := range []struct {
		office, grant, amount string
		status                int
	}{
		{"north", "price:create", "100", 201},
		{"north", "price:read", "100", 403},
		{"south", "price:create", "100", 403},
		{"south", "*", "100", 403},
		{"north", "price:create", "-1", 422},
	} {
		now := time.Now().Unix()
		token := jwt.NewWithClaims(jwt.SigningMethodEdDSA, jwt.MapClaims{"sub": "test", "office": tc.office, "permissions": []string{tc.grant}, "iat": now, "exp": now + 300, "jti": rand.Text(), "iss": "authority", "aud": "pricing", "tenantId": "tenant", "purpose": "review", "principalType": "human", "amr": []string{"mfa"}})
		token.Header["kid"] = "current"
		tok, err := token.SignedString(priv)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest("POST", "/api/v1/prices", strings.NewReader(`{"locality":"A","amount":`+tc.amount+`}`))
		req.Header.Set("Authorization", "Bearer "+tok)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != tc.status {
			t.Errorf("office=%s grant=%s got %d want %d", tc.office, tc.grant, w.Code, tc.status)
		}
	}
	var n int
	if err := db.QueryRow("SELECT count(*) FROM kp_audit").Scan(&n); err != nil || n != 1 {
		t.Fatalf("expected one committed event, got %d (%v)", n, err)
	}
}

func TestUnauthenticatedStartupCannotDowngradeEnterprise(t *testing.T) {
	db, err := store.Open(t.Context(), "sqlite", ":memory:", modules.All)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, auth := range []core.Auth{{Dev: true}, {Secret: []byte(rand.Text() + rand.Text())}} {
		req := httptest.NewRequest("POST", "/api/v1/prices", strings.NewReader(`{"locality":"A","amount":1}`))
		w := httptest.NewRecorder()
		core.Handler(db, modules.All, auth, nil).ServeHTTP(w, req)
		if w.Code != 503 {
			t.Errorf("missing enterprise authority must fail closed at startup: %d", w.Code)
		}
	}
}
