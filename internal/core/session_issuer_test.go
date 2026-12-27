package core

import (
	"crypto/rand"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestBoundIssuerSession(t *testing.T) {
	auth := Auth{Secret: []byte(rand.Text() + rand.Text()), Issuer: "test-issuer", Audience: "catalog"}
	t.Setenv("KIMEPOP_CONSOLE_IAM", "")
	t.Setenv("KIMEPOP_IAM_ORIGIN", "")
	t.Setenv("TENANT_ID", "east")
	t.Setenv("SERVICE_PURPOSE", "inventory")
	claims := Record{"userId": "reader", "sid": "issued", "kpSession": true, "kpTenant": "east", "kpPurpose": "inventory"}
	token, err := auth.Tokens().Sign(claims, []string{"ticket:read", "ticket:update"})
	if err != nil {
		t.Fatal(err)
	}
	check := func(raw string, allowed bool) {
		t.Helper()
		req := httptest.NewRequest("GET", "/api/v1/tickets", nil)
		req.Header.Set("Authorization", "Bearer "+raw)
		_, grants, err := principal(auth, req)
		if allowed && (err != nil || len(grants) != 1 || grants[0] != "ticket:read") {
			t.Fatal("expected reduced scope")
		}
		if !allowed && err == nil {
			t.Fatal("accepted unconfirmed session")
		}
	}
	check(token, false)
	var attempts atomic.Int32
	var mode atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/auth/me" || r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("unexpected request")
		}
		attempts.Add(1)
		switch mode.Load() {
		case 1:
			w.WriteHeader(401)
		case 2:
			http.Redirect(w, r, "/redirect", http.StatusFound)
		case 3:
			fmt.Fprint(w, `{"success":true,"data":{"user":{"userId":"somebody"},"permissions":["ticket:read"]}}`)
		default:
			fmt.Fprint(w, `{"success":true,"data":{"user":{"userId":"reader"},"permissions":["ticket:read","*"]}}`)
		}
	}))
	defer server.Close()
	for _, origin := range []string{"http://example.test", server.URL + "/x", server.URL + "?no", server.URL + "#bad", "https://actor@example.test"} {
		t.Setenv("KIMEPOP_IAM_ORIGIN", origin)
		check(token, false)
	}
	t.Setenv("KIMEPOP_IAM_ORIGIN", server.URL)
	t.Setenv("TENANT_ID", "foreign")
	check(token, false)
	t.Setenv("TENANT_ID", "east")
	t.Setenv("SERVICE_PURPOSE", "foreign")
	check(token, false)
	t.Setenv("SERVICE_PURPOSE", "inventory")
	if attempts.Load() != 0 {
		t.Fatal("credential sent to an invalid scope")
	}
	check(token, true)
	for _, m := range []int32{1, 2, 3} {
		mode.Store(m)
		check(token, false)
	}
	if attempts.Load() != 4 {
		t.Fatal("unexpected retry or redirect")
	}
	server.Close()
	check(token, false)
}

func TestBoundAccountScope(t *testing.T) {
	auth := Auth{SessionTenant: "east", SessionPurpose: "inventory"}
	claims := Record{"kpSession": true, "kpTenant": "east", "kpPurpose": "inventory"}
	if !localScope(auth, claims) {
		t.Fatal("exact scope rejected")
	}
	for name, value := range (Record{"kpSession": false, "kpTenant": "west", "kpPurpose": "foreign"}) {
		old := claims[name]
		claims[name] = value
		if localScope(auth, claims) {
			t.Fatalf("accepted altered %s", name)
		}
		claims[name] = old
	}
}
