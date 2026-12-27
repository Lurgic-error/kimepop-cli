package identity

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/scripts/replay"
)

func TestOriginalPasswordAssertions(t *testing.T) {
	replay.Run(t, "iamPasswords", func(method string, args []any) (any, error) {
		switch method {
		case "minimum":
			return MinimumLength, nil
		case "hash":
			plain, ok := args[0].(string)
			if !ok {
				return nil, fmt.Errorf("password must be a string")
			}
			return Hash(plain)
		case "verify":
			stored, _ := args[1].(string)
			if len(args) == 4 {
				parts := args[1].([]any)
				parts[int(args[2].(float64))] = strings.Repeat("A", int(args[3].(float64)))
				fields := make([]string, len(parts))
				for i, value := range parts {
					fields[i] = value.(string)
				}
				stored = strings.Join(fields, "$")
			}
			return Verify(args[0].(string), stored), nil
		}
		panic("unknown password operation")
	})
}

func TestOriginalTokenAssertions(t *testing.T) {
	replay.Run(t, "iamTokens", func(method string, args []any) (any, error) {
		switch method {
		case "accessMinutes":
			return AccessLifetime / time.Minute, nil
		case "refreshDays":
			return RefreshLifetime / (24 * time.Hour), nil
		case "mint":
			raw := MintRefresh()
			return map[string]any{"token": raw, "tokenHash": Digest(raw), "expiresAt": time.Now().Add(RefreshLifetime)}, nil
		case "matches":
			raw, _ := args[0].(string)
			digest, _ := args[1].(string)
			return MatchesRefresh(raw, digest), nil
		case "digest":
			return Digest(args[0].(string)), nil
		}
		opts := args[1].(map[string]any)
		tokens := Tokens{Secret: []byte(opts["secret"].(string)), Issuer: opts["issuer"].(string)}
		switch method {
		case "sign":
			actor := args[0].(map[string]any)
			grants := []string{}
			for _, p := range actor["permissions"].([]any) {
				grants = append(grants, p.(string))
			}
			delete(actor, "permissions")
			return tokens.Sign(actor, grants)
		case "decode":
			claims, _, err := tokens.Verify(args[0].(string))
			return claims, err
		}
		panic("unknown token operation")
	})
}
