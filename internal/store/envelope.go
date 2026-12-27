package store

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"regexp"
	"slices"
	"strings"
)

// FieldKeys can be supplied by an application's secret manager. The active
// wrapping key protects new values. Retain previous keys during rotation.
type FieldKeys struct {
	Active string
	Keys   map[string][]byte
	Search []byte
}
type FieldKeySource func(context.Context) (FieldKeys, error)

func WithFieldKeys(provider FieldKeySource) Option { return func(db *DB) { db.fieldKeys = provider } }

var keyID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
var errKeys = errors.New("invalid field key configuration")
var errEnvelope = errors.New("invalid encrypted envelope")

func fieldCipher(key []byte) (cipher.AEAD, error) {
	if len(key) != 32 {
		return nil, errKeys
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}
func (p *protection) configure(ctx context.Context, source FieldKeySource) error {
	var ring FieldKeys
	if source != nil {
		keys, err := source(ctx)
		if err != nil {
			return errKeys
		}
		ring = keys
	} else if raw := os.Getenv("KIMEPOP_FIELD_KEYS"); raw != "" {
		if json.Unmarshal([]byte(raw), &ring) != nil {
			return errKeys
		}
	} else {
		return nil
	}
	p.active = ring.Active
	p.wrapping = map[string]cipher.AEAD{}
	for id, key := range ring.Keys {
		if !keyID.MatchString(id) || hmac.Equal(key, ring.Search) {
			return errKeys
		}
		box, err := fieldCipher(key)
		if err != nil {
			return errKeys
		}
		p.wrapping[id] = box
	}
	if p.wrapping[p.active] == nil {
		return errKeys
	}
	p.search = slices.Clone(ring.Search)
	return nil
}
func (p protection) token(module, field, value string) (string, error) {
	if !p.match[[2]string{module, field}] || len(p.search) != 32 {
		return "", errKeys
	}
	mac := hmac.New(sha256.New, p.search)
	raw, _ := json.Marshal([]string{module, field, value})
	mac.Write(raw)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}
func (p protection) seal(module, id, field, value string) (string, error) {
	key := make([]byte, 32)
	defer clear(key)
	rand.Read(key)
	box, err := fieldCipher(key)
	if err != nil {
		return "", err
	}
	aad, _ := json.Marshal([]string{"kp-v2", p.active, module, id, field})
	wrapped := p.wrapping[p.active].Seal(nil, nil, key, aad)
	body := box.Seal(nil, nil, []byte(value), aad)
	return strings.Join([]string{"kp-v2", p.active, base64.RawStdEncoding.EncodeToString(wrapped), base64.RawStdEncoding.EncodeToString(body)}, "."), nil
}
func (p protection) open(module, id, field, value string) (string, error) {
	parts := strings.SplitN(value, ".", 4)
	if len(parts) != 4 || p.wrapping[parts[1]] == nil {
		return "", errEnvelope
	}
	aad, _ := json.Marshal([]string{"kp-v2", parts[1], module, id, field})
	wrapped, err := base64.RawStdEncoding.DecodeString(parts[2])
	if err != nil {
		return "", errEnvelope
	}
	key, err := p.wrapping[parts[1]].Open(nil, nil, wrapped, aad)
	if err != nil {
		return "", errEnvelope
	}
	defer clear(key)
	box, err := fieldCipher(key)
	if err != nil {
		return "", errEnvelope
	}
	body, err := base64.RawStdEncoding.DecodeString(parts[3])
	if err != nil {
		return "", errEnvelope
	}
	plain, err := box.Open(nil, nil, body, aad)
	if err != nil {
		return "", errEnvelope
	}
	defer clear(plain)
	return string(plain), nil
}
