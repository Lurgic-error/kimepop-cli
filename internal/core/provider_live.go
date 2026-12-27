package core

import (
	"context"
	"net/http"
	"net/url"
	"os"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"
)

// DiscoveryPolicy is a service-owned ceiling on external grants. The issuer
// can withdraw rights while an access token is still within its lifetime.
type DiscoveryPolicy struct {
	transport                                   *http.Transport
	client                                      OAuthClient
	issuer, audience, tenant, purpose, callback string
	fields                                      []string
	allowed, services                           map[string]bool
	requireHuman                                bool
}

var exactOperation = regexp.MustCompile("^[A-Za-z][A-Za-z0-9_-]{0,63}:[A-Za-z][A-Za-z0-9_-]{0,63}$")
var protectedOperation = regexp.MustCompile("(?i)^(users?|roles?|sessions?|auth|admin|console|workflow):")

func liveName(s string) bool {
	return exactName(s) && printable(s)
}

func printable(s string) bool {
	for _, c := range s {
		if c < 33 || c > 126 {
			return false
		}
	}
	return true
}

// LoadDiscoveryPolicy runs before opening the database or making discovery
// requests. The three confidential-client settings opt in together.
func LoadDiscoveryPolicy(enterprise bool, fields []string) (*DiscoveryPolicy, error) {
	mode := os.Getenv("OIDC_DISCOVERY")
	if mode != "" && mode != "true" && mode != "false" || mode == "true" && !enterprise {
		return nil, errProvider
	}
	present := false
	for _, pair := range os.Environ() {
		key, _, _ := strings.Cut(pair, "=")
		if !strings.HasPrefix(key, "KIMEPOP_OIDC_") {
			continue
		}
		switch key {
		case "KIMEPOP_OIDC_CLIENT_ID", "KIMEPOP_OIDC_CLIENT_SECRET", "KIMEPOP_OIDC_PERMISSIONS", "KIMEPOP_OIDC_REDIRECT_URI", "KIMEPOP_OIDC_CA_FILE", "KIMEPOP_OIDC_REQUIRE_HUMAN":
			present = true
		default:
			return nil, errProvider
		}
	}
	if !present {
		return nil, nil
	}
	if !enterprise || mode != "true" || os.Getenv("AUTH_MODE") != "jwt" {
		return nil, errProvider
	}
	for _, k := range []string{"JWT_SECRET", "JWT_SECRET_FILE", "JWT_PUBLIC_KEYS", "KIMEPOP_WORKLOAD_ISSUERS", "KIMEPOP_TENANT_MODE", "KIMEPOP_IAM_ORIGIN", "KIMEPOP_CONSOLE_IAM", "KIMEPOP_ACCOUNT_POLICY", "KIMEPOP_API_KEYS"} {
		if _, ok := os.LookupEnv(k); ok {
			return nil, errProvider
		}
	}
	p := &DiscoveryPolicy{
		client: OAuthClient{ID: os.Getenv("KIMEPOP_OIDC_CLIENT_ID"), Secret: os.Getenv("KIMEPOP_OIDC_CLIENT_SECRET")},
		issuer: os.Getenv("JWT_ISSUER"), audience: os.Getenv("JWT_AUDIENCE"), tenant: os.Getenv("TENANT_ID"),
		purpose: os.Getenv("SERVICE_PURPOSE"), fields: slices.Clone(fields),
		allowed: map[string]bool{}, services: map[string]bool{},
	}
	if !safeRedirect(p.issuer, "") || len(p.issuer) > 2048 || strings.Contains(p.issuer, "*") || strings.HasSuffix(p.issuer, "/") || strings.Contains(p.issuer, "/.well-known/") ||
		!scopePart.MatchString(p.tenant) || !scopePart.MatchString(p.purpose) ||
		!liveName(p.audience) || !liveName(p.client.ID) || p.client.ID == p.audience ||
		len(p.client.Secret) < 32 || len(p.client.Secret) > 4096 || !printable(p.client.Secret) {
		return nil, errProvider
	}
	if callback, ok := os.LookupEnv("KIMEPOP_OIDC_REDIRECT_URI"); ok {
		if !safeRedirect(callback, "") || len(callback) > 2048 || strings.Contains(callback, "*") {
			return nil, errProvider
		}
		p.callback = callback
	}
	for _, grant := range strings.Split(os.Getenv("KIMEPOP_OIDC_PERMISSIONS"), " ") {
		if !exactOperation.MatchString(grant) || protectedOperation.MatchString(grant) || p.allowed[grant] || len(p.allowed) >= 128 {
			return nil, errProvider
		}
		p.allowed[grant] = true
	}
	if raw := os.Getenv("SERVICE_SUBJECTS"); raw != "" {
		for _, subject := range strings.Split(raw, " ") {
			if !liveName(subject) || p.services[subject] || len(p.services) >= 128 {
				return nil, errProvider
			}
			p.services[subject] = true
		}
	}
	if value, present := os.LookupEnv("KIMEPOP_OIDC_REQUIRE_HUMAN"); present {
		if value != "true" {
			return nil, errProvider
		}
		p.requireHuman = true
	}
	if path, present := os.LookupEnv("KIMEPOP_OIDC_CA_FILE"); present {
		transport, err := providerTransport(path)
		if err != nil {
			return nil, err
		}
		p.transport = transport
	}
	return p, nil
}

// Bind returns a new verifier. A missing policy preserves ordinary enterprise
// discovery. Keycloak/Entra workload federation uses its own role mapping.
func (policy *DiscoveryPolicy) Bind(source *Provider) (*Provider, error) {
	if source == nil || source.Authority == nil || source.provider == nil {
		return nil, errProvider
	}
	if policy == nil {
		return source, nil
	}
	if source.issuer != policy.issuer || source.audience != policy.audience ||
		policy.transport != nil && source.provider.http.Transport != policy.transport ||
		!safeRedirect(source.provider.checkURL, source.issuer) {
		return nil, errProvider
	}
	copy := *source
	copy.live = policy
	return &copy, nil
}

func (p *Provider) Verify(raw string) (map[string]any, []string, error) {
	return p.VerifyContext(context.Background(), raw)
}

func (p *Provider) VerifyContext(ctx context.Context, raw string) (map[string]any, []string, error) {
	claims, grants, err := p.Authority.VerifyContext(ctx, raw)
	if err != nil || p.live == nil {
		return claims, grants, err
	}
	return p.live.confirm(ctx, p.provider, raw, claims)
}

func liveStrings(raw any) ([]string, bool) {
	values, ok := raw.([]any)
	if !ok || len(values) > 256 {
		return nil, false
	}
	var out []string
	for _, v := range values {
		s, ok := v.(string)
		if !ok {
			return nil, false
		}
		out = append(out, s)
	}
	return out, true
}

func liveGrants(record map[string]any) ([]string, bool) {
	if raw, present := record["permissions"]; present {
		return liveStrings(raw)
	}
	scope, _ := record["scope"].(string)
	var grants []string
	for _, value := range strings.Fields(scope) {
		if strings.Contains(value, ":") {
			grants = append(grants, value)
		}
	}
	return grants, len(grants) <= 256
}

func (p *DiscoveryPolicy) accepts(c map[string]any) bool {
	aud := c["aud"]
	if list, ok := aud.([]any); ok && len(list) == 1 {
		aud = list[0]
	}
	sub, _ := c["sub"].(string)
	id, _ := c["jti"].(string)
	exp, _ := c["exp"].(float64)
	if c["iss"] != p.issuer || aud != p.audience || !liveName(id) || !liveName(sub) || exp <= float64(time.Now().Unix()) ||
		c["tenantId"] != p.tenant || c["purpose"] != p.purpose || c["disabled"] == true || c["retired"] == true ||
		c["revoked"] == true || c["enabled"] == false || c["active"] == false {
		return false
	}
	if user, ok := c["userId"]; ok && user != sub {
		return false
	}
	for _, alias := range tenantClaims {
		if value, ok := c[alias]; ok && value != p.tenant {
			return false
		}
	}
	for _, alias := range purposeClaims {
		if value, ok := c[alias]; ok && value != p.purpose {
			return false
		}
	}
	org := ""
	for _, alias := range []string{"organizationId", "organization", "orgId", "organization_id", "org_id"} {
		if v, ok := c[alias]; ok {
			value, _ := v.(string)
			if !liveName(value) || org != "" && org != value {
				return false
			}
			org = value
		}
	}
	if org != "" {
		c["organizationId"] = org
	}
	if c["principalType"] == "service" {
		// Keep the reserved IDs even when services are disabled. A
		// provider must never reclassify a machine as a human.
		return !p.requireHuman && p.services[sub]
	}
	methods, ok := liveStrings(c["amr"])
	return c["principalType"] == "human" && !p.services[sub] && !strings.HasPrefix(sub, "service:") && ok && slices.Contains(methods, "mfa")
}

func (p *DiscoveryPolicy) confirm(ctx context.Context, source *provider, raw string, claims map[string]any) (map[string]any, []string, error) {
	signed, ok := liveGrants(claims)
	if !ok || !p.accepts(claims) {
		return nil, nil, errProvider
	}
	var status map[string]any
	if source.request(ctx, source.checkURL, p.client, url.Values{"token": {raw}, "token_type_hint": {"access_token"}}, &status) != nil ||
		status["active"] != true || !p.accepts(status) {
		return nil, nil, errProvider
	}
	for _, key := range append([]string{"jti", "sub", "exp", "sid", "principalType", "organizationId"}, p.fields...) {
		if !reflect.DeepEqual(claims[key], status[key]) {
			return nil, nil, errProvider
		}
	}
	// Tenant roles may further narrow the signed grants. Never materialize
	// rights from an assignment withdrawn since the access token was minted.
	if raw, exists := claims["tenantRoles"]; exists {
		roles, valid := liveStrings(raw)
		if !valid {
			return nil, nil, errProvider
		}
		current, _ := liveStrings(status["tenantRoles"])
		claims["tenantRoles"] = slices.DeleteFunc(roles, func(role string) bool { return !slices.Contains(current, role) })
	}
	live, ok := liveGrants(status)
	if !ok {
		return nil, nil, errProvider
	}
	var grants []string
	for _, grant := range signed {
		if !p.allowed[grant] || !slices.Contains(live, grant) {
			if claims["principalType"] == "service" {
				return nil, nil, errProvider
			}
			continue
		}
		if !slices.Contains(grants, grant) {
			grants = append(grants, grant)
		}
	}
	claims["permissions"] = grants
	return claims, grants, nil
}
