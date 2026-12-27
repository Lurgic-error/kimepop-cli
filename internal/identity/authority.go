package identity

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

type KeyProvider interface {
	Key(context.Context, string) (any, error)
}

func NewProviderAuthority(issuer, audience, tenant, purpose, services string, provider KeyProvider) (*Authority, error) {
	if provider == nil {
		return nil, errInvalidToken
	}
	for _, v := range []string{issuer, audience, tenant, purpose} {
		if strings.TrimSpace(v) == "" || strings.TrimSpace(v) != v {
			return nil, errInvalidToken
		}
	}
	return &Authority{issuer: issuer, audience: audience, tenant: tenant, purpose: purpose, services: strings.Fields(services), provider: provider}, nil
}

// Authority holds public keys only. A resource service cannot mint access
// tokens for itself or other services. Rotate by overlapping key IDs.
type Authority struct {
	provider                          KeyProvider
	issuer, audience, tenant, purpose string
	services                          []string
	keys                              map[string]ed25519.PublicKey
}

func NewAuthority(issuer, audience, tenant, purpose, services string, keySet []byte) (*Authority, error) {
	for _, value := range []string{issuer, audience, tenant, purpose} {
		if strings.TrimSpace(value) == "" || value != strings.TrimSpace(value) {
			return nil, errInvalidToken
		}
	}
	var encoded map[string]string
	if json.Unmarshal(keySet, &encoded) != nil || len(encoded) == 0 {
		return nil, errInvalidToken
	}
	keys := map[string]ed25519.PublicKey{}
	for id, value := range encoded {
		b, err := base64.RawURLEncoding.DecodeString(value)
		if err != nil || len(b) != ed25519.PublicKeySize || strings.TrimSpace(id) == "" {
			return nil, errInvalidToken
		}
		keys[id] = b
	}
	return &Authority{nil, issuer, audience, tenant, purpose, strings.Fields(services), keys}, nil
}

type claims struct {
	jwt.RegisteredClaims
	Kind        string   `json:"principalType"`
	Methods     []string `json:"amr"`
	Permissions []string `json:"permissions"`
	Tenant      string   `json:"tenantId"`
	Purpose     string   `json:"purpose"`
	UserID      string   `json:"userId"`
}

func (a *Authority) Verify(raw string) (map[string]any, []string, error) {
	return a.VerifyContext(context.Background(), raw)
}
func (a *Authority) VerifyContext(ctx context.Context, raw string) (map[string]any, []string, error) {
	if len(raw) > 8192 {
		return nil, nil, errInvalidToken
	}
	c := new(claims)
	token, err := jwt.ParseWithClaims(raw, c, func(t *jwt.Token) (any, error) {
		kid, _ := t.Header["kid"].(string)
		if a.provider != nil {
			typ, _ := t.Header["typ"].(string)
			if kid == "" || !strings.EqualFold(typ, "at+jwt") && !strings.EqualFold(typ, "application/at+jwt") {
				return nil, errInvalidToken
			}
			return a.provider.Key(ctx, kid)
		}
		key, ok := a.keys[kid]
		if !ok {
			return nil, errInvalidToken
		}
		return key, nil
	}, jwt.WithValidMethods([]string{"EdDSA", "RS256"}), jwt.WithIssuer(a.issuer), jwt.WithAudience(a.audience), jwt.WithExpirationRequired(), jwt.WithIssuedAt())
	if err != nil || !token.Valid || c.IssuedAt == nil || c.ExpiresAt.Sub(c.IssuedAt.Time) > 15*time.Minute || c.Tenant != a.tenant || c.Purpose != a.purpose || strings.TrimSpace(c.ID) == "" || strings.TrimSpace(c.Subject) == "" || c.UserID != "" && c.UserID != c.Subject {
		return nil, nil, errInvalidToken
	}
	switch c.Kind {
	case "human":
		if !slices.Contains(c.Methods, "mfa") {
			return nil, nil, errInvalidToken
		}
	case "service":
		if !slices.Contains(a.services, c.Subject) {
			return nil, nil, errInvalidToken
		}
	default:
		return nil, nil, errInvalidToken
	}
	payload, err := jwt.NewParser().DecodeSegment(strings.Split(raw, ".")[1])
	var fields map[string]any
	if err != nil || json.Unmarshal(payload, &fields) != nil {
		return nil, nil, errInvalidToken
	}
	fields["userId"], fields["principalType"], fields["tenantId"], fields["purpose"], fields["jti"] = c.Subject, c.Kind, c.Tenant, c.Purpose, c.ID
	if a.provider != nil && len(c.Permissions) == 0 {
		scope, _ := fields["scope"].(string)
		c.Permissions = strings.Fields(scope)
	}
	return fields, c.Permissions, nil
}

func (a *Authority) Scope() (string, string) { return a.tenant, a.audience }
