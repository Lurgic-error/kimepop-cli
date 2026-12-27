package identity

import (
	"crypto/rand"
	"strings"
	"testing"
	"time"
)

func TestScheduledExpiryProfileIsSpecificToOneServiceAndModule(t *testing.T) {
	secret := make([]byte, 48)
	if _, err := rand.Read(secret); err != nil {
		t.Fatal(err)
	}
	service := Tokens{Secret: secret, Issuer: "test", Audience: "operations"}
	perms := []string{"pass:expire", "pass:changeStatus"}
	actor := map[string]any{"userId": "scheduler", "principalType": "service"}
	before := time.Now().Truncate(time.Second)
	raw, err := service.Sign(actor, perms)
	if err != nil {
		t.Fatal(err)
	}
	until, ok := ExpiryProfile(raw, "scheduler", "pass")
	if !ok || until.Before(before.Add(AccessLifetime)) || until.After(time.Now().Add(AccessLifetime)) {
		t.Fatal("wrong expiry from the issued service profile")
	}
	if _, _, err := service.Verify(raw); err != nil {
		t.Fatal("issued profile failed actual verification")
	}
	reject := func(profile, owner, module string) {
		t.Helper()
		if expiry, ok := ExpiryProfile(profile, owner, module); ok || !expiry.IsZero() {
			t.Fatal("invalid scheduler configuration reported ready")
		}
	}
	for _, v := range []string{"", strings.Repeat("a", 8193), "incomplete", "incomplete.data.", "unreadable.data.example"} {
		reject(v, "scheduler", "pass")
	}
	reject(raw, "other", "pass")
	reject(raw, "scheduler", "account")
	for _, tc := range []struct {
		claims map[string]any
		grants []string
	}{
		{map[string]any{"userId": "scheduler", "principalType": "human"}, perms},
		{map[string]any{"userId": "scheduler", "principalType": "service", "name": "unnecessary"}, perms},
		{actor, perms[:1]}, {actor, []string{"pass:expire", "pass:expire"}}, {actor, []string{"pass:expire", "pass:changeStatus", "pass:read"}},
	} {
		wrong, err := service.Sign(tc.claims, tc.grants)
		if err != nil {
			t.Fatal(err)
		}
		reject(wrong, "scheduler", "pass")
	}
}
