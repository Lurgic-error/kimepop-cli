package core

import (
	"os"
	"regexp"
	"slices"
	"strings"
)

// A deployment owns a separate database or schema. These checks bind bearer
// credentials to its tenant and purpose. They do not filter shared tables.
var scopePart = regexp.MustCompile("^[A-Za-z][A-Za-z0-9_-]{0,62}$")
var tenantClaims = []string{"tenant", "tenantId", "tenant_id", "kpTenant"}
var purposeClaims = []string{"purpose", "servicePurpose", "service_purpose", "kpPurpose"}

func configureTenant(auth *Auth) {
	mode, configured := os.LookupEnv("KIMEPOP_TENANT_MODE")
	if !configured {
		return
	}
	tenant, purpose := os.Getenv("TENANT_ID"), os.Getenv("SERVICE_PURPOSE")
	if mode != "isolated" || auth.Dev || auth.Authority != nil || os.Getenv("KIMEPOP_API_KEYS") != "" || os.Getenv("AUTH_MODE") != "jwt" ||
		!scopePart.MatchString(tenant) || !scopePart.MatchString(purpose) ||
		strings.TrimSpace(auth.Issuer) == "" || strings.TrimSpace(auth.Audience) == "" ||
		len(strings.TrimSpace(string(auth.Secret))) < 32 {
		panic("invalid isolated tenant configuration")
	}
	for _, name := range auth.ActorFields {
		if slices.Contains(tenantClaims, name) || slices.Contains(purposeClaims, name) {
			panic("tenant scope cannot be mapped to an actor attribute")
		}
	}
	auth.Isolated = true
	auth.SessionTenant, auth.SessionPurpose = tenant, purpose
}
func tenantScopeMatches(auth Auth, claims Record) bool {
	if !auth.Isolated {
		return true
	}
	matches := func(keys []string, expected string) bool {
		if claims[keys[0]] != expected {
			return false
		}
		for _, alias := range keys[1:] {
			if candidate, ok := claims[alias]; ok && candidate != expected {
				return false
			}
		}
		return true
	}
	return matches(tenantClaims, auth.SessionTenant) && matches(purposeClaims, auth.SessionPurpose)
}
