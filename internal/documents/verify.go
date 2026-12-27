package documents

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"strings"
	"time"
)

type Signer struct {
	Key           ed25519.PrivateKey
	KeyID, Issuer string
}
type Trust struct {
	Issuer string
	Keys   map[string]ed25519.PublicKey
}
type Claim struct {
	Number          string `json:"number"`
	Revision        int    `json:"revision"`
	Key             string `json:"key"`
	Issuer          string `json:"issuer"`
	Digest          string `json:"sha256"`
	Issued, Expires time.Time
}

func contentHash(data []byte) string { h := sha256.Sum256(data); return hex.EncodeToString(h[:]) }
func signed(payload []byte) []byte   { return append([]byte("kimepop-file-v1\x00"), payload...) }
func (s Signer) Issue(number string, revision int, data []byte, now, expiry time.Time) (string, error) {
	if len(s.Key) != ed25519.PrivateKeySize || len(data) == 0 || !code.MatchString(s.KeyID) || !code.MatchString(number) || revision <= 0 || !code.MatchString(s.Issuer) || now.IsZero() || !expiry.After(now) {
		return "", errDocument
	}
	c := Claim{number, revision, s.KeyID, s.Issuer, contentHash(data), now.UTC(), expiry.UTC()}
	raw, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	enc := base64.RawURLEncoding
	return enc.EncodeToString(raw) + "." + enc.EncodeToString(ed25519.Sign(s.Key, signed(raw))), nil
}
func (t Trust) Verify(token string, data []byte, at time.Time) (Claim, error) {
	if len(data) == 0 {
		return Claim{}, errDocument
	}
	return t.verifyDigest(token, contentHash(data), at)
}
func (t Trust) verifyDigest(token, digest string, at time.Time) (Claim, error) {
	var c Claim
	if len(token) > 2048 {
		return c, errDocument
	}
	a, b, ok := strings.Cut(token, ".")
	enc := base64.RawURLEncoding.Strict()
	raw, err := enc.DecodeString(a)
	if !ok || err != nil || enc.EncodeToString(raw) != a || json.Unmarshal(raw, &c) != nil {
		return Claim{}, errDocument
	}
	signature, err := enc.DecodeString(b)
	key := t.Keys[c.Key]
	if err != nil || enc.EncodeToString(signature) != b || len(key) != ed25519.PublicKeySize || !ed25519.Verify(key, signed(raw), signature) || t.Issuer == "" || c.Issuer != t.Issuer || c.Digest != digest || c.Issued.After(at) || !at.Before(c.Expires) {
		return Claim{}, errDocument
	}
	return c, nil
}
