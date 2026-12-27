package identity

import (
	"encoding/base64"
	"encoding/json"
	"slices"
	"strings"
	"time"
)

// ExpiryProfile checks shape and narrowness for the operator's outgoing
// credential. It is NOT authentication. The service additionally verifies
// the signature, ordinary issuer/audience policy and current endpoint grants.
func ExpiryProfile(raw, actor, module string) (time.Time, bool) {
	if len(raw) == 0 || len(raw) > 8192 || actor == "" || module == "" {
		return time.Time{}, false
	}
	parts := strings.Split(raw, ".")
	if len(parts) != 3 || parts[2] == "" {
		return time.Time{}, false
	}
	h, headerErr := base64.RawURLEncoding.DecodeString(parts[0])
	body, bodyErr := base64.RawURLEncoding.DecodeString(parts[1])
	var header struct{ Alg string }
	var claims map[string]json.RawMessage
	if headerErr != nil || bodyErr != nil || json.Unmarshal(h, &header) != nil || header.Alg != "HS256" ||
		json.Unmarshal(body, &claims) != nil {
		return time.Time{}, false
	}
	for name := range claims {
		switch name {
		case "userId", "principalType", "iat", "exp", "permissions", "iss", "aud", "nbf", "jti", "sub":
		default:
			return time.Time{}, false
		}
	}
	var id, kind, subject string
	var issued, expires int64
	var grants []string
	now := time.Now().Unix()
	if json.Unmarshal(claims["userId"], &id) != nil || id != actor ||
		claims["sub"] != nil && (json.Unmarshal(claims["sub"], &subject) != nil || subject != actor) ||
		json.Unmarshal(claims["principalType"], &kind) != nil || kind != "service" ||
		json.Unmarshal(claims["iat"], &issued) != nil || issued <= 0 || issued > now ||
		json.Unmarshal(claims["exp"], &expires) != nil || expires <= now || expires-issued > 3600 ||
		json.Unmarshal(claims["permissions"], &grants) != nil || len(grants) != 2 ||
		!slices.Contains(grants, module+":changeStatus") || !slices.Contains(grants, module+":expire") {
		return time.Time{}, false
	}
	return time.Unix(expires, 0), true
}
