package application_test

import (
	"encoding/json"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

// A paired Node consumer validates both arrays independently and then
// intersects them. A valid session can have no grants at either boundary.
func TestIAMEmptyPermissionArrays(t *testing.T) {
	a := newAccount(t)
	a.auth.Accounts, a.auth.Sessions = &app.AccountPolicy{}, a.db
	a.api = a.service(a.db)
	check := func(label string, permissions any) {
		t.Helper()
		if body, err := json.Marshal(permissions); err != nil || string(body) != "[]" {
			t.Errorf("%s must serialize an empty permission array", label)
		}
	}
	noGrants := func(user record) {
		delete(user, "roles")
		delete(user, "directPermissions")
	}
	a.update(t, noGrants)
	for _, existing := range []bool{false, true} {
		if existing {
			a.update(t, func(user record) { user["directPermissions"] = []string{"product:read"} })
		}
		claims, signed, err := a.auth.Tokens().Verify(a.login(t)["accessToken"].(string))
		if err != nil {
			t.Fatal(err)
		}
		if existing {
			if !a.auth.Allows(claims, signed, "product:read") {
				t.Fatal("test account did not initially have read access")
			}
			a.update(t, noGrants)
		} else {
			check("signed token", claims["permissions"])
		}
		actor, current, err := a.auth.SessionPrincipal(t.Context(), claims, signed, a.now)
		if err != nil || actor["userId"] != "u" || len(current) != 0 {
			t.Fatal("expected a confirmed session without any access")
		}
		me, err := a.api.Authenticate(t.Context(), app.AuthRequest{
			Operation: "me", Actor: actor, Grants: current, Now: a.now,
		})
		if err != nil {
			t.Fatal(err)
		}
		check("session profile", me["permissions"])
	}
}
