package identity

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	AccessLifetime  = 15 * time.Minute
	RefreshLifetime = 30 * 24 * time.Hour
)

type Tokens struct {
	Secret           []byte
	Issuer, Audience string
}

var errInvalidToken = errors.New("invalid token or configuration")

func (t Tokens) Sign(actor map[string]any, permissions []string) (string, error) {
	id, _ := actor["userId"].(string)
	if len(t.Secret) < 32 || strings.TrimSpace(id) == "" {
		return "", errInvalidToken
	}
	for _, name := range strings.Fields("permissions iat exp iss aud nbf jti sub") {
		if _, exists := actor[name]; exists {
			return "", fmt.Errorf("%w: reserved claim %q", errInvalidToken, name)
		}
	}
	claims := jwt.MapClaims(maps.Clone(actor))
	now := time.Now()
	claims["iat"], claims["exp"], claims["permissions"] = now.Unix(), now.Add(AccessLifetime).Unix(), permissions
	if t.Issuer != "" {
		claims["iss"] = t.Issuer
	}
	if t.Audience != "" {
		claims["aud"] = t.Audience
	}
	s, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(t.Secret)
	if err != nil {
		return "", errInvalidToken
	}
	if len(s) > 8192 {
		largest, size := "", 0
		for k, v := range claims {
			if raw, _ := json.Marshal(v); len(raw) > size {
				largest, size = k, len(raw)
			}
		}
		return "", fmt.Errorf("%w: token exceeds 8192 characters (largest claim %q)", errInvalidToken, largest)
	}
	return s, nil
}

func (t Tokens) Verify(raw string) (map[string]any, []string, error) {
	if len(raw) > 8192 {
		return nil, nil, fmt.Errorf("%w: token too long", errInvalidToken)
	}
	if len(t.Secret) < 32 {
		return nil, nil, errInvalidToken
	}
	options := []jwt.ParserOption{jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired(), jwt.WithIssuedAt()}
	if t.Issuer != "" {
		options = append(options, jwt.WithIssuer(t.Issuer))
	}
	if t.Audience != "" {
		options = append(options, jwt.WithAudience(t.Audience))
	}
	token, err := jwt.Parse(raw, func(*jwt.Token) (any, error) { return t.Secret, nil }, options...)
	if errors.Is(err, jwt.ErrTokenExpired) {
		return nil, nil, fmt.Errorf("%w: token expired", errInvalidToken)
	}
	if err != nil || !token.Valid {
		return nil, nil, errInvalidToken
	}
	claims := token.Claims.(jwt.MapClaims)
	id, _ := claims["userId"].(string)
	if id == "" {
		id, _ = claims.GetSubject()
	}
	if strings.TrimSpace(id) == "" {
		return nil, nil, errInvalidToken
	}
	claims["userId"] = id
	list, _ := claims["permissions"].([]any)
	grants := []string{}
	kind, marked := claims["principalType"]
	for _, v := range list {
		s, ok := v.(string)
		if !ok {
			return nil, nil, errInvalidToken
		}
		// Some applications omit principalType from their actor projection.
		// A contradictory attestation must never outlive that projection.
		if s == "workflow:human" && marked && kind != "human" {
			continue
		}
		grants = append(grants, s)
	}
	if len(grants) != len(list) {
		claims["permissions"] = grants
	}
	return claims, grants, nil
}

func Allows(grants []string, permission string) bool {
	resource, _, _ := strings.Cut(permission, ":")
	return slices.Contains(grants, "*") || slices.Contains(grants, permission) || slices.Contains(grants, resource+":*")
}

// ExpandPermissions returns the distinct catalogue entries covered by grants.
func ExpandPermissions(grants, catalogue []string) []string {
	out := []string{}
	for _, p := range catalogue {
		if Allows(grants, p) {
			out = append(out, p)
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}
