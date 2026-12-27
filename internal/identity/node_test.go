package identity

import (
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"maps"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/scrypt"
)

// iamTokens.test.js, iamActorSnapshotTokenRoundTrip.test.js
func TestNodeAccessTokens(t *testing.T) {
	secret := []byte(rand.Text() + rand.Text())
	tokens := Tokens{Secret: secret, Issuer: "id", Audience: "petroleum"}
	actor := map[string]any{"userId": "u1", "employeeId": "e1", "office": "north", "fullName": "Ada"}
	for _, k := range strings.Fields("iat exp nbf iss aud sub jti permissions") {
		t.Run("reserved_"+k, func(t *testing.T) {
			c := maps.Clone(actor)
			c[k] = "x"
			if _, err := tokens.Sign(c, nil); err == nil || !strings.Contains(err.Error(), k) {
				t.Fatal("accepted reserved claim")
			}
		})
	}
	for name, id := range map[string]any{"absent": nil, "empty": "", "space": "  ", "array": []string{"u1"}, "number": 42} {
		t.Run("invalid_"+name, func(t *testing.T) {
			if _, err := tokens.Sign(map[string]any{"userId": id}, nil); err == nil {
				t.Fatal("invalid identity signed")
			}
		})
	}
	raw, err := tokens.Sign(actor, []string{"asset:read"})
	if err != nil {
		t.Fatal(err)
	}
	claims, grants, err := tokens.Verify(raw)
	if err != nil || len(grants) != 1 || grants[0] != "asset:read" {
		t.Fatal("bad grants")
	}
	for k, v := range actor {
		if claims[k] != v {
			t.Errorf("lost %s", k)
		}
	}
	if claims["exp"].(float64)-claims["iat"].(float64) != 900 {
		t.Error("unexpected lifetime")
	}
	huge := maps.Clone(actor)
	huge["large"] = strings.Repeat("a", 8200)
	if _, err := tokens.Sign(huge, nil); err == nil || !strings.Contains(err.Error(), "large") {
		t.Error("oversized token minted")
	}
	now := time.Now()
	for _, name := range strings.Fields("expired futureIssuedAt missingExpiry issuer audience wrongSecret malformedGrants none wrongAlgorithm tampered oversized") {
		t.Run(name, func(t *testing.T) {
			c := jwt.MapClaims{"userId": "u1", "iss": "id", "aud": "petroleum", "exp": now.Add(time.Hour).Unix()}
			var key any = secret
			var method jwt.SigningMethod = jwt.SigningMethodHS256
			switch name {
			case "expired":
				c["exp"] = now.Add(-time.Minute).Unix()
			case "futureIssuedAt":
				c["iat"] = now.Add(time.Hour).Unix()
			case "missingExpiry":
				delete(c, "exp")
			case "issuer":
				c["iss"] = "wrong"
			case "audience":
				c["aud"] = "other"
			case "wrongSecret":
				key = []byte(rand.Text() + rand.Text())
			case "malformedGrants":
				c["permissions"] = []any{"*", true}
			case "none":
				method = jwt.SigningMethodNone
				key = jwt.UnsafeAllowNoneSignatureType
			case "wrongAlgorithm":
				method = jwt.SigningMethodHS512
			}
			signed, e := jwt.NewWithClaims(method, c).SignedString(key)
			if e != nil {
				t.Fatal(e)
			}
			if name == "tampered" {
				signed = "x" + signed
			}
			if name == "oversized" {
				signed = strings.Repeat("a", 8193)
			}
			start := time.Now()
			_, _, e = tokens.Verify(signed)
			if name == "oversized" && (time.Since(start) > 100*time.Millisecond || e == nil || !strings.Contains(e.Error(), "too long")) {
				t.Error("expected early oversized rejection")
			}
			if name == "expired" && (e == nil || !strings.Contains(e.Error(), "expired")) {
				t.Error("expected expiry diagnostic")
			}
			if e == nil {
				t.Fatal("accepted invalid token")
			}
		})
	}
}

func TestNodeRefreshTokens(t *testing.T) {
	seen := map[string]bool{}
	for range 200 {
		token := MintRefresh()
		digest := Digest(token)
		if len(token) < 43 || seen[digest] || digest != Digest(token) || strings.Contains(digest, token) {
			t.Fatal("refresh token uniqueness, size or digest")
		}
		seen[digest] = true
	}
	a, b := MintRefresh(), MintRefresh()
	if a == b || len(a) < 43 || len(Digest(a)) != 64 || Digest(a) == a || Digest(a) == Digest(b) {
		t.Fatal("refresh token entropy or hashing")
	}
}

func TestNodePasswordFormats(t *testing.T) {
	password := rand.Text()
	a, err := Hash(password)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Hash(password)
	if err != nil {
		t.Fatal(err)
	}
	if a == b || !strings.HasPrefix(a, "scrypt$32768$8$3$") || !Verify(password, b) || Verify("wrong", a) {
		t.Fatal("hash contract")
	}
	salt := make([]byte, 16)
	rand.Read(salt)
	key, err := scrypt.Key([]byte(password), salt, 32768, 8, 1, 64)
	if err != nil {
		t.Fatal(err)
	}
	enc := base64.StdEncoding.EncodeToString
	if !Verify(password, fmt.Sprintf("scrypt$32768$8$1$%s$%s", enc(salt), enc(key))) {
		t.Fatal("old cost format rejected")
	}
	for _, cost := range []string{"2147483648$8$1", "32767$8$1", "4096$33$1", "4096$8$17", "524288$8$1", "131072$8$8", "0$0$0", "bad"} {
		t.Run(cost, func(t *testing.T) {
			if Verify(password, "scrypt$"+cost+"$"+enc(salt)+"$"+enc(key)) {
				t.Error("bad cost accepted")
			}
		})
	}
	for _, size := range []int{0, 1, 7, 65, 129, 10000} {
		if Verify(password, "scrypt$32768$8$1$"+enc(make([]byte, size))+"$"+enc(key)) || Verify(password, "scrypt$32768$8$1$"+enc(salt)+"$"+enc(make([]byte, size))) {
			t.Error("malformed salt/key accepted")
		}
	}
}

func TestNodeOversizedClaimDiagnostic(t *testing.T) {
	secret := []byte(rand.Text() + rand.Text())
	value := strings.Repeat("sensitive", 1024)
	if _, err := (Tokens{Secret: secret}).Sign(map[string]any{"userId": "u", "region": value}, nil); err == nil || !strings.Contains(err.Error(), "region") || strings.Contains(err.Error(), "sensitive") {
		t.Error("missing safe largest claim name")
	}
}
func TestAuthorityConfiguration(t *testing.T) {
	for _, keys := range []string{"{}", "null", "invalid", `{"bad":"!!"}`, `{"key":"YQ"}`, `{"":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}`} {
		if _, err := NewAuthority("iss", "aud", "tenant", "purpose", "", []byte(keys)); err == nil {
			t.Error("accepted malformed keyset")
		}
	}
	for i := range 4 {
		v := []string{"iss", "aud", "tenant", "purpose"}
		v[i] = " "
		if _, err := NewAuthority(v[0], v[1], v[2], v[3], "", []byte(`{"key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}`)); err == nil {
			t.Error("empty scope accepted")
		}
	}
}

func TestOversizeClaimsExplainCharacterLimit(t *testing.T) {
	_, err := (Tokens{Secret: []byte(rand.Text() + rand.Text())}).Sign(map[string]any{"userId": "u-1", "bio": strings.Repeat("x", 9000)}, []string{})
	if err == nil || !strings.Contains(err.Error(), "character") || !strings.Contains(err.Error(), "bio") {
		t.Fatal("missing character limit or field name")
	}
}
