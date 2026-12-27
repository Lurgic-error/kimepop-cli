package core

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/golang-jwt/jwt/v5"
)

// SignInFlow must remain server-side and bound to the initiating browser.
// A callback consumes the flow even on failure.
type SignInFlow struct {
	used                                     atomic.Bool
	authority                                *Provider
	client                                   OAuthClient
	callback, broker, state, nonce, verifier string
	deadline                                 time.Time
}

// BrowserSession contains a bearer credential. Do not serialize it into
// a browser cookie, a query string or logs.
type BrowserSession struct {
	Subject                string
	AccessToken            string `json:"-"`
	authority              *Provider
	clientID, callback, id string
	expiry                 time.Time
}

func safeRedirect(raw, origin string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.RawQuery != "" || u.ForceQuery || strings.ContainsAny(raw, "#\\") {
		return false
	}
	if origin == "" {
		return true
	}
	base, err := url.Parse(origin)
	return err == nil && base.Host == u.Host
}

// BeginSignIn starts a confidential-client authorization code flow. A
// configured SAML alias requires a trusted Keycloak broker and claim mapping.
func (p *Provider) BeginSignIn(client OAuthClient, callback, scope, samlAlias string) (*SignInFlow, string, error) {
	if p != nil && p.live != nil && (p.live.callback != callback || p.live.client != client) {
		return nil, "", errProvider
	}
	if p == nil || p.provider == nil || !safeRedirect(p.provider.loginURL, p.issuer) || p.provider.tokenURL == "" || !safeRedirect(callback, "") || !exactName(client.ID) || client.Secret == "" || client.ID == p.audience || !slices.Contains(strings.Fields(scope), "openid") || samlAlias != "" && !exactName(samlAlias) {
		return nil, "", errProvider
	}
	f := &SignInFlow{authority: p, client: client, callback: callback, broker: samlAlias, state: rand.Text(), nonce: rand.Text(), verifier: rand.Text() + rand.Text(), deadline: time.Now().Add(5 * time.Minute)}
	challenge := sha256.Sum256([]byte(f.verifier))
	query := url.Values{"client_id": {client.ID}, "redirect_uri": {callback}, "scope": {scope}, "response_type": {"code"}, "nonce": {f.nonce}, "state": {f.state}, "code_challenge_method": {"S256"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])}}
	if samlAlias != "" {
		query.Set("kc_idp_hint", samlAlias)
	}
	return f, p.provider.loginURL + "?" + query.Encode(), nil
}

type browserClaims struct {
	jwt.RegisteredClaims
	Nonce      string `json:"nonce"`
	Client     string `json:"azp"`
	Session    string `json:"sid"`
	Provider   string `json:"identity_provider"`
	Protocol   string `json:"identity_provider_protocol"`
	AccessHash string `json:"at_hash"`
}

func (f *SignInFlow) Complete(ctx context.Context, response url.Values) (*BrowserSession, error) {
	if f == nil || f.used.Swap(true) || time.Now().After(f.deadline) || response.Has("error") || len(response["state"]) != 1 || subtle.ConstantTimeCompare([]byte(f.state), []byte(response.Get("state"))) != 1 || len(response["code"]) != 1 || response.Get("code") == "" || len(response.Get("code")) > 4096 || len(response["iss"]) != 1 || response.Get("iss") != f.authority.issuer {
		return nil, errProvider
	}
	p := f.authority
	var reply struct {
		ID     string `json:"id_token"`
		Access string `json:"access_token"`
		Type   string `json:"token_type"`
	}
	form := url.Values{"grant_type": {"authorization_code"}, "code": {response.Get("code")}, "code_verifier": {f.verifier}, "redirect_uri": {f.callback}}
	if p.provider.request(ctx, p.provider.tokenURL, f.client, form, &reply) != nil || !strings.EqualFold(reply.Type, "Bearer") || len(reply.ID) > 16384 {
		return nil, errProvider
	}
	actor, _, err := p.VerifyContext(ctx, reply.Access)
	if err != nil || actor["principalType"] != "human" {
		return nil, errProvider
	}
	segments := strings.Split(reply.ID, ".")
	if len(segments) != 3 {
		return nil, errProvider
	}
	for _, raw := range segments[:2] {
		b, err := base64.RawURLEncoding.DecodeString(raw)
		if err != nil || schema.CheckJSON(b) != nil {
			return nil, errProvider
		}
	}
	var c browserClaims
	token, err := jwt.ParseWithClaims(reply.ID, &c, func(t *jwt.Token) (any, error) {
		kid, _ := t.Header["kid"].(string)
		if kid == "" || t.Header["typ"] != nil && t.Header["typ"] != "JWT" {
			return nil, errProvider
		}
		return p.provider.Key(ctx, kid)
	}, jwt.WithValidMethods([]string{"RS256", "EdDSA"}), jwt.WithIssuer(p.issuer), jwt.WithAudience(f.client.ID), jwt.WithExpirationRequired(), jwt.WithIssuedAt())
	if err != nil || !token.Valid || c.IssuedAt == nil || c.IssuedAt.Time.Before(f.deadline.Add(-6*time.Minute)) || c.Nonce != f.nonce || c.Subject != actor["userId"] || c.Session == "" || c.Session != actor["sid"] || len(c.Audience) != 1 || c.Client != "" && c.Client != f.client.ID {
		return nil, errProvider
	}
	if f.broker != "" && (c.Provider != f.broker || c.Protocol != "saml") {
		return nil, errProvider
	}
	if c.AccessHash != "" {
		sum := sha256.Sum256([]byte(reply.Access))
		half := sum[:16]
		if token.Method.Alg() == "EdDSA" {
			digest := sha512.Sum512([]byte(reply.Access))
			half = digest[:32]
		}
		if c.AccessHash != base64.RawURLEncoding.EncodeToString(half) {
			return nil, errProvider
		}
	}
	id, _ := actor["jti"].(string)
	exp, _ := actor["exp"].(float64)
	return &BrowserSession{Subject: c.Subject, AccessToken: reply.Access, authority: p, clientID: f.client.ID, callback: f.callback, id: id, expiry: time.Unix(int64(exp), 0)}, nil
}

type SessionRevoker interface {
	EnterpriseScope(string, string) bool
	Revoke(context.Context, string, time.Time) error
}

// SignOut invalidates the local token before returning the provider logout
// redirect. Never put an access token or ID token into a redirect URL.
func (s *BrowserSession) SignOut(ctx context.Context, db SessionRevoker, landing string) (string, error) {
	if s == nil || s.authority == nil || db == nil || !db.EnterpriseScope(s.authority.Scope()) || !safeRedirect(landing, s.callback) {
		return "", errProvider
	}
	if time.Now().Before(s.expiry) && db.Revoke(ctx, s.id, s.expiry) != nil {
		return "", errProvider
	}
	p := s.authority
	if !safeRedirect(p.provider.logoutURL, p.issuer) {
		return "", errProvider
	}
	return p.provider.logoutURL + "?" + url.Values{"client_id": {s.clientID}, "post_logout_redirect_uri": {landing}}.Encode(), nil
}

func sessionRevocation(issuer, sid string) string {
	raw, _ := json.Marshal([]string{"kp-logout-v1", issuer, sid})
	return identity.Digest(string(raw))
}

// AcceptLogout implements the signed, session-specific back-channel profile.
// Replays have the same revocation deadline. The issuer must stop issuing
// new tokens for the session before notifying its relying parties.
func (p *Provider) AcceptLogout(ctx context.Context, db SessionRevoker, clientID, raw string) error {
	if p == nil || p.provider == nil || db == nil || !db.EnterpriseScope(p.Scope()) || !exactName(clientID) || clientID == p.audience || len(raw) > 8192 {
		return errProvider
	}
	parts := strings.Split(raw, ".")
	if len(parts) != 3 {
		return errProvider
	}
	for _, part := range parts[:2] {
		b, err := base64.RawURLEncoding.DecodeString(part)
		if err != nil || schema.CheckJSON(b) != nil {
			return errProvider
		}
	}
	var c struct {
		jwt.RegisteredClaims
		Session string                    `json:"sid"`
		Nonce   json.RawMessage           `json:"nonce"`
		Events  map[string]map[string]any `json:"events"`
	}
	token, err := jwt.ParseWithClaims(raw, &c, func(t *jwt.Token) (any, error) {
		kid, _ := t.Header["kid"].(string)
		if kid == "" || t.Header["typ"] != "logout+jwt" {
			return nil, errProvider
		}
		return p.provider.Key(ctx, kid)
	}, jwt.WithValidMethods([]string{"RS256", "EdDSA"}), jwt.WithIssuer(p.issuer), jwt.WithAudience(clientID), jwt.WithIssuedAt(), jwt.WithExpirationRequired())
	if err != nil || !token.Valid || c.IssuedAt == nil || time.Since(c.IssuedAt.Time) > 5*time.Minute || !exactName(c.Session) || !exactName(c.ID) || c.Nonce != nil || c.Events["http://schemas.openid.net/event/backchannel-logout"] == nil {
		return errProvider
	}
	return db.Revoke(ctx, sessionRevocation(p.issuer, c.Session), c.IssuedAt.Add(15*time.Minute))
}
