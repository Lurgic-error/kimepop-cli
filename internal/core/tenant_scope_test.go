package core

import (
	"crypto/rand"
	"maps"
	"net/http/httptest"
	"testing"
)

func TestIsolatedTenant(t *testing.T) {
	t.Setenv("KIMEPOP_TENANT_MODE", "isolated")
	t.Setenv("AUTH_MODE", "jwt")
	t.Setenv("KIMEPOP_IAM_ORIGIN", "")
	t.Setenv("KIMEPOP_CONSOLE_IAM", "")
	t.Setenv("TENANT_ID", "east-2")
	t.Setenv("SERVICE_PURPOSE", "product_api")
	a := Auth{Secret: []byte(rand.Text() + rand.Text()), Issuer: "issuer", Audience: "product"}
	configureTenant(&a)
	claims := Record{"userId": "reader", "tenant": "east-2", "purpose": "product_api"}
	check := func(claims Record, want bool) {
		t.Helper()
		token, err := a.Tokens().Sign(claims, []string{"ticket:read"})
		if err != nil {
			t.Fatal("fixture failed")
		}
		req := httptest.NewRequest("GET", "/api/v1/tickets", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		_, err = actorFor(a, req, "ticket:read")
		if (err == nil) != want {
			t.Errorf("invalid principal status, expected authorized=%t", want)
		}
		if _, err = actorFor(a, req, "ticket:update"); err == nil {
			t.Error("unexpected grant")
		}
	}
	check(claims, true)
	for _, name := range []string{"tenant", "purpose", "tenantId", "tenant_id", "servicePurpose", "service_purpose", "kpTenant", "kpPurpose"} {
		for _, value := range []any{nil, []string{"east-2"}, "foreign"} {
			bad := maps.Clone(claims)
			bad[name] = value
			check(bad, false)
		}
	}
	check(Record{"userId": "reader", "kpTenant": "east-2", "kpPurpose": "product_api"}, false)
	badConfig := func(a Auth) {
		t.Helper()
		defer func() {
			if recover() == nil {
				t.Error("invalid tenant configuration accepted")
			}
		}()
		configureTenant(&a)
	}
	for _, b := range []Auth{{}, {Dev: true, Secret: a.Secret, Issuer: a.Issuer, Audience: a.Audience},
		{Secret: a.Secret, Issuer: a.Issuer, Audience: " "}, {Secret: a.Secret, Issuer: a.Issuer, Audience: a.Audience, ActorFields: []string{"tenant_id"}}} {
		badConfig(b)
	}
	for k, v := range map[string]string{"KIMEPOP_API_KEYS": "{}", "AUTH_MODE": "dev", "TENANT_ID": "east.2", "SERVICE_PURPOSE": "1", "KIMEPOP_TENANT_MODE": "schema"} {
		t.Run(k, func(t *testing.T) { t.Setenv(k, v); badConfig(a) })
	}
}
