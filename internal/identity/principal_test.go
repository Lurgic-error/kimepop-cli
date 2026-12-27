package identity

import (
	"crypto/rand"
	"slices"
	"testing"
)

func TestActorProjectionAndWorkflowGrant(t *testing.T) {
	secret := make([]byte, 48)
	if _, err := rand.Read(secret); err != nil {
		t.Fatal(err)
	}
	tokens := Tokens{Secret: secret, Issuer: "local", Audience: "cases"}
	for _, kind := range []string{"machine", "human"} {
		actor := map[string]any{"userId": "fixture", "principalType": kind}
		raw, err := tokens.Sign(actor, []string{"case:read", "workflow:human"})
		if err != nil {
			t.Fatal(err)
		}
		claims, grants, err := tokens.Verify(raw)
		if err != nil || claims["principalType"] != kind || !slices.Contains(grants, "case:read") || slices.Contains(grants, "workflow:human") != (kind == "human") {
			t.Fatal("incorrect principal projection")
		}
		if _, ok := actor["permissions"]; ok {
			t.Fatal("actor was mutated")
		}
	}
	if _, err := tokens.Sign(map[string]any{"userId": "fixture", "unencodable": make(chan int)}, nil); err == nil {
		t.Fatal("unencodable actor was accepted")
	}
}
