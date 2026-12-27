package core

import (
	"crypto/rand"
	"net/http/httptest"
	"testing"
)

func TestSignedIssuingScope(t *testing.T) {
	auth := Auth{Secret: []byte(rand.Text() + rand.Text())}
	for _, c := range []struct {
		claims Record
		valid  bool
	}{
		{Record{"purpose": "release", "tenant": "north"}, true},
		{Record{"purpose": "other"}, false},
		{Record{"principalType": "service"}, false},
		{Record{"tenantId": "north", "tenant": "other"}, false},
		{Record{"purpose": "release", "servicePurpose": "other"}, false},
	} {
		c.claims["userId"] = "issuer"
		token, err := auth.Tokens().Sign(c.claims, []string{"purpose:release"})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest("PATCH", "/issue", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		_, _, err = checkedScope(auth, req, access{actor: Record{"userId": "issuer"}}, "release")
		if (err == nil) != c.valid {
			t.Error("unexpected result for", c.claims)
		}
	}
}
