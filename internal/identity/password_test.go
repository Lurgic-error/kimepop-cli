package identity

import (
	"crypto/rand"
	"strings"
	"testing"
)

func TestPasswords(t *testing.T) {
	plain := "  " + rand.Text() + "é "
	stored, err := Hash(plain)
	if err != nil {
		t.Fatal(err)
	}
	if !Verify(strings.Replace(plain, "é", "e\u0301", 1), stored) || Verify(strings.TrimSpace(plain), stored) {
		t.Fatal("canonical or whitespace mismatch")
	}
	if Verify(plain, strings.Replace(stored, "32768", "4294967296", 1)) {
		t.Fatal("accepted unbounded cost")
	}
	if _, err = Hash(strings.Repeat("e\u0301", 6)); err == nil {
		t.Fatal("short normalized password")
	}
}

func TestTokenBoundary(t *testing.T) {
	tokens := Tokens{Secret: []byte(rand.Text() + rand.Text()), Issuer: "project", Audience: "api"}
	if _, err := tokens.Sign(map[string]any{"userId": "test", "exp": 123}, nil); err == nil {
		t.Fatal("accepted reserved claim")
	}
	signed, err := tokens.Sign(map[string]any{"userId": "test"}, []string{"asset:*"})
	if err != nil {
		t.Fatal(err)
	}
	_, grants, err := tokens.Verify(signed)
	if err != nil || !Allows(grants, "asset:read") || Allows(grants, "user:read") {
		t.Fatal("bad grants")
	}
	tokens.Audience = "other"
	if _, _, err = tokens.Verify(signed); err == nil {
		t.Fatal("accepted wrong audience")
	}
}
