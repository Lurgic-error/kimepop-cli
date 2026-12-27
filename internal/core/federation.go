package core

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/golang-jwt/jwt/v5"
)

// Federation trusts only operator-bound workloads. Each binding owns a local
// identity, with a separate translation of external roles to exact permissions.
type Federation struct {
	tenant, audience, purpose string
	issuers                   map[string]*workloadIssuer
}
type workloadBinding struct {
	Subject, Client, Service string
	Roles                    map[string]string
}
type workloadIssuer struct {
	Kind, Issuer, Audience string
	Bindings               []workloadBinding
	directory              string
	keys                   *provider
}

var directoryPath = regexp.MustCompile(`^/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/v2\.0$`)
var realmPath = regexp.MustCompile(`/realms/[A-Za-z0-9_.-]+$`)

func exactName(s string) bool {
	return s != "" && len(s) <= 256 && !strings.ContainsAny(s, "* \t\r\n\x00")
}

func DiscoverFederation(ctx context.Context, first, audience, tenant, purpose, services, config string, client *http.Client) (*Federation, error) {
	var sources []*workloadIssuer
	d := json.NewDecoder(strings.NewReader(config))
	d.DisallowUnknownFields()
	if len(config) > 65536 || schema.CheckJSON([]byte(config)) != nil || d.Decode(&sources) != nil || len(sources) == 0 || len(sources) > 8 || sources[0] == nil || first != sources[0].Issuer || !exactName(audience) {
		return nil, errProvider
	}
	f := &Federation{tenant, audience, purpose, make(map[string]*workloadIssuer)}
	used := map[string]bool{}
	allowed := strings.Fields(services)
	for _, s := range sources {
		if s == nil || f.issuers[s.Issuer] != nil || !exactName(s.Audience) || len(s.Bindings) == 0 {
			return nil, errProvider
		}
		u, err := url.Parse(s.Issuer)
		if err != nil {
			return nil, errProvider
		}
		switch s.Kind {
		case "keycloak":
			if !realmPath.MatchString(u.Path) {
				return nil, errProvider
			}
		case "entra":
			match := directoryPath.FindStringSubmatch(u.Path)
			if match == nil {
				return nil, errProvider
			}
			s.directory = match[1]
		default:
			return nil, errProvider
		}
		subjects := map[string]bool{}
		for _, b := range s.Bindings {
			if !exactName(b.Subject) || !exactName(b.Client) || !exactName(b.Service) || !slices.Contains(allowed, b.Service) || subjects[b.Subject] || used[b.Service] || len(b.Roles) == 0 {
				return nil, errProvider
			}
			subjects[b.Subject], used[b.Service] = true, true
			for role, permission := range b.Roles {
				if !exactName(role) || !exactName(permission) {
					return nil, errProvider
				}
			}
		}
		f.issuers[s.Issuer] = s
	}
	for _, s := range sources {
		p, err := Discover(ctx, s.Issuer, s.Audience, tenant, purpose, services, client)
		if err != nil {
			return nil, errProvider
		}
		s.keys = p.provider
	}
	return f, nil
}
func (f *Federation) Scope() (string, string) { return f.tenant, f.audience }
func (f *Federation) Verify(raw string) (map[string]any, []string, error) {
	return f.VerifyContext(context.Background(), raw)
}

type workloadClaims struct {
	jwt.RegisteredClaims
	Client     string   `json:"azp"`
	Type       string   `json:"typ"`
	Directory  string   `json:"tid"`
	Version    string   `json:"ver"`
	ObjectType string   `json:"idtyp"`
	Unique     string   `json:"uti"`
	Scope      string   `json:"scp"`
	Tenant     string   `json:"tenantId"`
	Purpose    string   `json:"purpose"`
	Roles      []string `json:"roles"`
	Access     map[string]struct {
		Roles []string `json:"roles"`
	} `json:"resource_access"`
}

func (f *Federation) VerifyContext(ctx context.Context, raw string) (map[string]any, []string, error) {
	if f == nil || len(raw) > 8192 {
		return nil, nil, errProvider
	}
	parts := strings.Split(raw, ".")
	if len(parts) != 3 {
		return nil, nil, errProvider
	}
	var route struct {
		Issuer string `json:"iss"`
	}
	// Unverified data can only select an already configured provider.
	for i := range 2 {
		b, err := base64.RawURLEncoding.DecodeString(parts[i])
		if err != nil || schema.CheckJSON(b) != nil || i == 1 && json.Unmarshal(b, &route) != nil {
			return nil, nil, errProvider
		}
	}
	s := f.issuers[route.Issuer]
	if s == nil {
		return nil, nil, errProvider
	}
	var c workloadClaims
	t, err := jwt.ParseWithClaims(raw, &c, func(t *jwt.Token) (any, error) {
		kid, _ := t.Header["kid"].(string)
		if kid == "" || t.Header["typ"] != "JWT" {
			return nil, errProvider
		}
		return s.keys.Key(ctx, kid)
	}, jwt.WithValidMethods([]string{"RS256"}), jwt.WithIssuer(s.Issuer), jwt.WithAudience(s.Audience), jwt.WithExpirationRequired(), jwt.WithIssuedAt())
	if err != nil || !t.Valid || c.IssuedAt == nil || c.ExpiresAt.Sub(c.IssuedAt.Time) > 15*time.Minute || c.Tenant != "" && c.Tenant != f.tenant || c.Purpose != "" && c.Purpose != f.purpose {
		return nil, nil, errProvider
	}
	var id string
	var roles []string
	switch s.Kind {
	case "keycloak":
		if c.Type != "Bearer" {
			return nil, nil, errProvider
		}
		id, roles = c.ID, c.Access[s.Audience].Roles
	case "entra":
		if c.Directory != s.directory || c.Version != "2.0" || c.ObjectType != "app" || c.Scope != "" {
			return nil, nil, errProvider
		}
		id, roles = c.Unique, c.Roles
	}
	if !exactName(id) {
		return nil, nil, errProvider
	}
	for _, b := range s.Bindings {
		if b.Subject != c.Subject || b.Client != c.Client {
			continue
		}
		var grants []string
		for _, role := range roles {
			if grant := b.Roles[role]; grant != "" && !slices.Contains(grants, grant) {
				grants = append(grants, grant)
			}
		}
		if len(grants) == 0 {
			return nil, nil, errProvider
		}
		return map[string]any{"userId": b.Service, "principalType": "service", "tenantId": f.tenant, "purpose": f.purpose, "jti": identity.Digest(s.Issuer + "\x00" + id)}, grants, nil
	}
	return nil, nil, errProvider
}
