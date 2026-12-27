package core

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type requestBudget interface {
	ReserveRequests(context.Context, map[string]int, time.Time, time.Duration) (bool, error)
}
type apiCredential struct {
	Digest      string
	Permissions []string
	Expires     int64
	SigningKey  string
}
type traffic struct {
	PayloadLimits                                                                map[string]int64
	AuditDenials                                                                 bool
	PerUser, PerTenant, PerService, PerEndpoint, TimeoutMs, Concurrency, MaxBody int
	Administrative                                                               map[string][]netip.Prefix
	keys                                                                         map[string]apiCredential
	slots                                                                        chan struct{}
	budget                                                                       requestBudget
}

func trafficConfig(repo Repository, auth Auth) *traffic {
	p := &traffic{}
	p.budget, _ = repo.(requestBudget)
	for name, out := range map[string]any{"KIMEPOP_TRAFFIC_POLICY": p, "KIMEPOP_API_KEYS": &p.keys} {
		if raw := os.Getenv(name); raw != "" {
			dec := json.NewDecoder(strings.NewReader(raw))
			dec.DisallowUnknownFields()
			if schema.CheckJSON([]byte(raw)) != nil || dec.Decode(out) != nil {
				panic("invalid " + name)
			}
		}
	}
	if len(p.keys) > 0 && (auth.Authority != nil || auth.Dev) {
		panic("API keys require standard JWT mode")
	}
	for name, k := range p.keys {
		digest, err := hex.DecodeString(k.Digest)
		if err != nil || len(digest) != 32 || len(name) < 1 || len(name) > 64 || strings.ContainsAny(name, ". \t\r\n") || k.Expires <= 0 || len(k.Permissions) == 0 || k.SigningKey != "" && len(k.SigningKey) < 32 {
			panic("invalid API credential configuration")
		}
		for _, grant := range k.Permissions {
			if strings.Contains(grant, "*") || strings.TrimSpace(grant) == "" {
				panic("API credentials require explicit permissions")
			}
		}
	}
	for _, n := range []int{p.PerUser, p.PerTenant, p.PerService, p.PerEndpoint, p.MaxBody, p.TimeoutMs, p.Concurrency} {
		if n < 0 || n > 1<<30 {
			panic("invalid traffic policy limit")
		}
	}
	for permission, limit := range p.PayloadLimits {
		if strings.TrimSpace(permission) == "" || limit < 1 || limit > 1<<30 {
			panic("invalid payload limit")
		}
	}
	if p.Concurrency > 65536 || p.TimeoutMs > 300000 {
		panic("invalid request resource limit")
	}
	if p.Concurrency > 0 {
		p.slots = make(chan struct{}, p.Concurrency)
	}
	return p
}

func (p *traffic) authenticate(auth Auth, r *http.Request, m Module, route schema.Route) (access, error) {
	raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "ApiKey ")
	if !ok {
		var live bool
		actor, grants, err := checkedPrincipal(auth, r, nil, &live)
		if err != nil {
			return access{}, err
		}
		if !auth.Allows(actor, grants, route.Permission) {
			return access{actor: actor}, forbidden
		}
		return access{actor: actor, grants: grants, liveSession: live}, nil
	}
	if len(r.Header.Values("Authorization")) != 1 || m.IAM || len(raw) > 512 {
		return access{}, unauthenticated
	}
	name, token, _ := strings.Cut(raw, ".")
	credential, ok := p.keys[name]
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(token)))
	if !ok || len(token) < 32 || time.Now().Unix() >= credential.Expires || !hmac.Equal([]byte(credential.Digest), []byte(digest)) {
		return access{}, unauthenticated
	}
	if credential.SigningKey != "" && !p.validSignature(r, name, credential.SigningKey) {
		return access{}, unauthenticated
	}
	actor := Record{"userId": "api:" + name, "principalType": "service"}
	if !slices.Contains(credential.Permissions, route.Permission) {
		return access{actor: actor}, forbidden
	}
	return access{actor: actor, grants: slices.Clone(credential.Permissions)}, nil
}
func (p *traffic) validSignature(r *http.Request, name, key string) bool {
	if p.budget == nil {
		return false
	}
	for _, h := range []string{"X-Signature-Timestamp", "X-Signature-Nonce", "X-Signature"} {
		if len(r.Header.Values(h)) != 1 {
			return false
		}
	}
	stamp, nonce := r.Header.Get("X-Signature-Timestamp"), r.Header.Get("X-Signature-Nonce")
	now := time.Now()
	ts, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil || ts < now.Unix()-300 || ts > now.Unix()+300 || len(nonce) < 16 || len(nonce) > 128 {
		return false
	}
	body, err := io.ReadAll(r.Body)
	if err != nil {
		return false
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	mac := hmac.New(sha256.New, []byte(key))
	fmt.Fprintf(mac, "%s\n%s\n%s\n%s\n%x", stamp, nonce, r.Method, r.RequestURI, sha256.Sum256(body))
	signature, err := hex.DecodeString(r.Header.Get("X-Signature"))
	if err != nil || !hmac.Equal(signature, mac.Sum(nil)) {
		return false
	}
	bucket := app.Tag([]string{"signature", name, nonce})
	ok, err := p.budget.ReserveRequests(r.Context(), map[string]int{bucket: 1}, now, 11*time.Minute)
	return ok && err == nil
}
func (p *traffic) guard(w http.ResponseWriter, r *http.Request, caller access, m Module, route schema.Route, next http.Handler) {
	deny := func(err error) {
		slog.Warn("request policy denied", "module", m.Key, "action", route.Action)
		fail(w, err)
	}
	if prefixes, ok := p.Administrative[route.Permission]; ok {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		addr, parseErr := netip.ParseAddr(host)
		if err != nil || parseErr != nil || !slices.ContainsFunc(prefixes, func(network netip.Prefix) bool { return network.Contains(addr.Unmap()) }) {
			deny(forbidden)
			return
		}
	}
	if p.TimeoutMs > 0 {
		ctx, cancel := context.WithTimeout(r.Context(), time.Duration(p.TimeoutMs)*time.Millisecond)
		defer cancel()
		r = r.WithContext(ctx)
	}
	limited := func() {
		w.Header().Set("Retry-After", "60")
		deny(app.Problem{Code: "RATE_LIMITED", Message: "Request budget exhausted"})
	}
	if p.slots != nil {
		select {
		case p.slots <- struct{}{}:
			defer func() { <-p.slots }()
		default:
			limited()
			return
		}
	}
	budgets := map[string]int{}
	tenant, _ := caller.actor["tenantId"].(string)
	principal, _ := caller.actor["userId"].(string)
	add := func(kind, id string, limit int) {
		if limit > 0 {
			budgets[app.Tag([]string{kind, tenant, id})] = limit
		}
	}
	if caller.actor["principalType"] == "service" {
		add("service", principal, p.PerService)
	} else {
		add("user", principal, p.PerUser)
	}
	add("tenant", "", p.PerTenant)
	add("endpoint", route.Method+" "+route.Path, p.PerEndpoint)
	if len(budgets) != 0 {
		if p.budget == nil {
			deny(forbidden)
			return
		}
		ok, err := p.budget.ReserveRequests(r.Context(), budgets, time.Now(), time.Minute)
		if err != nil {
			deny(err)
			return
		}
		if !ok {
			limited()
			return
		}
	}
	next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), accessKey{}, caller)))
}
