// Package identity contains the password and token primitives shared by the
// IAM use cases. It has no repository or HTTP dependencies.
package identity

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/crypto/scrypt"
	"golang.org/x/text/unicode/norm"
)

const MinimumLength = 12

func Canonical(s string) string { return norm.NFKC.String(s) }

// Bound concurrent memory-hard operations independently of the login limiter.
var slots = make(chan struct{}, 4)

func derive(plain string, salt []byte, n, r, p, length int) ([]byte, error) {
	slots <- struct{}{}
	defer func() { <-slots }()
	return scrypt.Key([]byte(Canonical(plain)), salt, n, r, p, length)
}

func Hash(plain string) (string, error) {
	if utf8.RuneCountInString(Canonical(plain)) < MinimumLength {
		return "", errors.New("password must have at least 12 characters")
	}
	salt := make([]byte, 16)
	rand.Read(salt)
	key, err := derive(plain, salt, 32768, 8, 3, 64)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("scrypt$32768$8$3$%s$%s", base64.StdEncoding.EncodeToString(salt), base64.StdEncoding.EncodeToString(key)), nil
}

func Verify(plain, stored string) bool {
	if stored == "" {
		// Perform the same work for an unknown email as for a known account.
		_, _ = derive(plain, make([]byte, 16), 32768, 8, 3, 64)
		return false
	}
	if len(stored) > 320 {
		return false
	}
	parts := strings.Split(stored, "$")
	if len(parts) != 6 || parts[0] != "scrypt" {
		return false
	}
	n, _ := strconv.Atoi(parts[1])
	r, _ := strconv.Atoi(parts[2])
	p, _ := strconv.Atoi(parts[3])
	if n < 4096 || n > 1<<20 || n&(n-1) != 0 || r < 1 || r > 32 || p < 1 || p > 16 || n*r > 1<<21 || n*r*p > 1<<22 {
		return false
	}
	salt, e := base64.StdEncoding.DecodeString(parts[4])
	expected, err := base64.StdEncoding.DecodeString(parts[5])
	if e != nil || err != nil || len(salt) < 8 || len(salt) > 64 || len(expected) < 16 || len(expected) > 128 {
		return false
	}
	actual, err := derive(plain, salt, n, r, p, len(expected))
	return err == nil && subtle.ConstantTimeCompare(actual, expected) == 1
}

func MintRefresh() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func Digest(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// MatchesRefresh confirms the retrieved session belongs to the presented token.
func MatchesRefresh(raw, stored string) bool {
	return raw != "" && subtle.ConstantTimeCompare([]byte(Digest(raw)), []byte(stored)) == 1
}
