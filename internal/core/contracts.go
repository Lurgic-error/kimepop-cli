package core

import (
	"net/http"
	"net/url"
	"os"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
)

// Operation is the routing subset of a service-owned OpenAPI operation.
type Operation struct {
	ID         string `json:"operationId"`
	Method     string `json:"method"`
	Path       string `json:"path"`
	Permission string `json:"permission"`
	Anonymous  bool   `json:"anonymous,omitempty"`
	Private    bool   `json:"private,omitempty"`
	IfMatch    bool   `json:"ifMatch,omitempty"`
	Idempotent bool   `json:"idempotencyKey,omitempty"`
}

// Endpoint is an HTTP adapter. The receiving use case must still authorize
// the record, validate the revision and commit any idempotency receipt.
type Endpoint func(http.ResponseWriter, *http.Request, Record)

// PublicEligible is also checked when loading the generated routing table.
func (op Operation) PublicEligible() bool {
	return !op.Private && op.Permission == "public" && (op.Method == http.MethodGet || op.Method == http.MethodPost && op.Idempotent)
}

// ContractRouter has no public bindings.
func ContractRouter(repo Repository, auth Auth, ops []Operation, bindings map[string]Endpoint, other http.Handler) http.Handler {
	return ContractRouterWithPublic(repo, auth, ops, bindings, nil, other)
}

// ContractRouterWithPublic keeps public adapters separate from handlers that
// require an authenticated actor. No route falls back from one to the other.
func ContractRouterWithPublic(repo Repository, auth Auth, ops []Operation, bindings map[string]Endpoint, public map[string]http.Handler, other http.Handler) http.Handler {
	auth.Dev = false
	if auth.Authority != nil {
		scope, ok := repo.(interface{ EnterpriseScope(string, string) bool })
		if !ok || !scope.EnterpriseScope(auth.Authority.Scope()) {
			return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { fail(w, forbidden) })
		}
		auth.Revocations, _ = repo.(application.Revocations)
		auth.DirectoryClient = os.Getenv("KIMEPOP_SCIM_CLIENT")
	}
	mux := http.NewServeMux()
	for _, op := range ops {
		handle := bindings[op.ID]
		mux.Handle(op.Method+" "+op.Path, middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			var actor Record
			if op.Anonymous {
				if !op.PublicEligible() || public[op.ID] == nil || r.Method != op.Method {
					fail(w, forbidden)
					return
				}
			} else {
				caller, err := actorFor(auth, r, op.Permission)
				if err != nil {
					fail(w, err)
					return
				}
				actor = caller.actor
				if handle == nil || op.Private && (auth.Authority == nil || actor["principalType"] != "service") {
					fail(w, forbidden)
					return
				}
			}
			if _, err := url.ParseQuery(r.URL.RawQuery); err != nil || len(r.Header.Values("Idempotency-Key")) > 1 || len(r.Header.Values("If-Match")) > 1 {
				fail(w, bad("Invalid query or repeated request header"))
				return
			}
			if op.IfMatch && strings.TrimSpace(r.Header.Get("If-Match")) == "" {
				send(w, http.StatusPreconditionRequired, Record{"success": false, "message": "If-Match is required."})
				return
			}
			if op.Idempotent && strings.TrimSpace(r.Header.Get("Idempotency-Key")) == "" {
				send(w, http.StatusBadRequest, Record{"success": false, "message": "Idempotency-Key is required."})
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
			if op.Anonymous {
				req := r.Clone(r.Context())
				req.Header.Del("Authorization")
				req.Header.Del("Proxy-Authorization")
				req.Header.Del("Cookie")
				public[op.ID].ServeHTTP(w, req)
				return
			}
			handle(w, r, actor)
		})))
	}
	// OPTIONS does not match a method-specific contract. Handle browser
	// preflights even when the fallback is a plain 404 handler.
	preflight := middleware(other)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions && r.Header.Get("Origin") != "" {
			preflight.ServeHTTP(w, r)
			return
		}
		other.ServeHTTP(w, r)
	})
	if linked, ok := other.(linkedHandler); ok {
		return linkedHandler{mux, linked.links}
	}
	return mux
}
