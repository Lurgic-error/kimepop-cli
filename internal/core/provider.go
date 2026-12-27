package core

import (
	"context"
	"crypto/ed25519"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/golang-jwt/jwt/v5"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

var errProvider = errors.New("invalid identity provider response")

type Provider struct {
	*identity.Authority
	provider         *provider
	issuer, audience string
	live             *DiscoveryPolicy
}
type provider struct {
	http                        http.Client
	keysURL, tokenURL, checkURL string
	loginURL, logoutURL         string
	mu                          sync.Mutex
	failedUntil, expires, retry time.Time
	keys                        map[string]any
}

type OAuthClient struct{ ID, Secret string }

// Discovery is anchored exclusively in operator configuration. Never use an
// unverified JWT issuer, key URL or redirect to choose an outbound destination.
func Discover(ctx context.Context, issuer, audience, tenant, purpose, services string, client *http.Client) (*Provider, error) {
	base, err := url.Parse(issuer)
	if err != nil || base.Scheme != "https" || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" || strings.TrimRight(issuer, "/") != issuer {
		return nil, errProvider
	}
	for _, v := range []string{audience, tenant, purpose} {
		if strings.TrimSpace(v) == "" || strings.TrimSpace(v) != v {
			return nil, errProvider
		}
	}
	p := &provider{}
	if client != nil {
		p.http.Transport = client.Transport
	}
	p.http.Timeout = 4 * time.Second
	p.http.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	var discovery struct {
		Issuer string `json:"issuer"`
		Keys   string `json:"jwks_uri"`
		Token  string `json:"token_endpoint"`
		Check  string `json:"introspection_endpoint"`
		Login  string `json:"authorization_endpoint"`
		Logout string `json:"end_session_endpoint"`
	}
	if p.request(ctx, issuer+"/.well-known/openid-configuration", OAuthClient{}, nil, &discovery) != nil || discovery.Issuer != issuer || discovery.Keys == "" {
		return nil, errProvider
	}
	for _, raw := range []string{discovery.Keys, discovery.Token, discovery.Check} {
		if raw == "" {
			continue
		}
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Host != base.Host || u.User != nil || u.Fragment != "" {
			return nil, errProvider
		}
	}
	p.loginURL, p.logoutURL = discovery.Login, discovery.Logout
	p.keysURL, p.tokenURL, p.checkURL = discovery.Keys, discovery.Token, discovery.Check
	if err = p.refresh(ctx); err != nil {
		return nil, err
	}
	a, err := identity.NewProviderAuthority(issuer, audience, tenant, purpose, services, p)
	if err != nil {
		return nil, err
	}
	return &Provider{Authority: a, provider: p, issuer: issuer, audience: audience}, nil
}

func (p *provider) request(ctx context.Context, endpoint string, client OAuthClient, form url.Values, out any) error {
	if endpoint == "" {
		return errProvider
	}
	method := "GET"
	var body io.Reader
	if form != nil {
		if client.ID == "" || client.Secret == "" {
			return errProvider
		}
		method = "POST"
		body = strings.NewReader(form.Encode())
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, body)
	if err != nil {
		return errProvider
	}
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.SetBasicAuth(url.QueryEscape(client.ID), url.QueryEscape(client.Secret))
	}
	req.Header.Set("Accept", "application/json")
	res, err := p.http.Do(req)
	if err != nil {
		return errProvider
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 256*1024+1))
	if err != nil || len(raw) > 256*1024 || res.StatusCode != 200 || json.Unmarshal(raw, out) != nil {
		return errProvider
	}
	return nil
}
func (p *provider) refresh(ctx context.Context) error {
	var set struct {
		Keys []struct{ Kid, Kty, Use, Alg, N, E, Crv, X string }
	}
	if err := p.request(ctx, p.keysURL, OAuthClient{}, nil, &set); err != nil || len(set.Keys) > 64 {
		return errProvider
	}
	next := map[string]any{}
	for _, jwk := range set.Keys {
		if jwk.Use != "" && jwk.Use != "sig" {
			continue
		}
		if jwk.Kid == "" || next[jwk.Kid] != nil {
			return errProvider
		}
		switch jwk.Kty {
		case "RSA":
			raw, err := base64.RawURLEncoding.DecodeString(jwk.N)
			n := new(big.Int).SetBytes(raw)
			if err != nil || n.BitLen() < 2048 || n.BitLen() > 8192 || jwk.E != "AQAB" || jwk.Alg != "" && jwk.Alg != "RS256" {
				return errProvider
			}
			next[jwk.Kid] = &rsa.PublicKey{N: n, E: 65537}
		case "OKP":
			raw, err := base64.RawURLEncoding.DecodeString(jwk.X)
			if err != nil || jwk.Crv != "Ed25519" || len(raw) != ed25519.PublicKeySize || jwk.Alg != "" && jwk.Alg != "EdDSA" {
				return errProvider
			}
			next[jwk.Kid] = ed25519.PublicKey(raw)
		}
	}
	if len(next) == 0 {
		return errProvider
	}
	p.keys = next
	p.expires = time.Now().Add(5 * time.Minute)
	p.retry = time.Now().Add(30 * time.Second)
	return nil
}
func (p *provider) Key(ctx context.Context, kid string) (any, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := time.Now()
	if now.After(p.expires) && now.Before(p.failedUntil) {
		return nil, errProvider
	}
	if now.After(p.expires) || p.keys[kid] == nil && now.After(p.retry) {
		if err := p.refresh(ctx); err != nil {
			p.retry = now.Add(30 * time.Second)
			p.failedUntil = p.retry
			return nil, err
		}
	}
	if key := p.keys[kid]; key != nil {
		return key, nil
	}
	return nil, errProvider
}

func (a *Provider) ClientCredentials(ctx context.Context, client OAuthClient, scope string) (string, error) {
	if a.provider == nil {
		return "", errProvider
	}
	var token struct {
		Value  string `json:"access_token"`
		Kind   string `json:"token_type"`
		Expiry int    `json:"expires_in"`
	}
	if err := a.provider.request(ctx, a.provider.tokenURL, client, url.Values{"grant_type": {"client_credentials"}, "scope": {scope}}, &token); err != nil || token.Value == "" || !strings.EqualFold(token.Kind, "Bearer") || token.Expiry <= 0 {
		return "", errProvider
	}
	return token.Value, nil
}

// Introspect checks liveness for a token already validated by the service.
func (a *Provider) Introspect(ctx context.Context, client OAuthClient, raw string) (string, error) {
	if a.provider == nil || raw == "" || len(raw) > 8192 {
		return "", errProvider
	}
	var state struct {
		Active bool
		jwt.RegisteredClaims
	}
	if err := a.provider.request(ctx, a.provider.checkURL, client, url.Values{"token": {raw}}, &state); err != nil || !state.Active || state.Subject == "" || state.Issuer != a.issuer || jwt.NewValidator(jwt.WithExpirationRequired(), jwt.WithAudience(a.audience)).Validate(&state) != nil {
		return "", errProvider
	}
	return state.Subject, nil
}
