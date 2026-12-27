package core

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/telemetry"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type problem struct {
	Status        int
	Code, Message string
}

var unauthenticated = application.Problem{Code: "AUTHENTICATION_ERROR", Message: "Authentication required"}
var forbidden = application.Problem{Code: "AUTHORIZATION_ERROR", Message: "Permission denied"}

func bad(s string) error { return application.Problem{Code: "VALIDATION_ERROR", Message: s} }

func send(w http.ResponseWriter, status int, data Record) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(data); err != nil {
		slog.Error("encode response", "errorType", fmt.Sprintf("%T", err))
	}
}

func fail(w http.ResponseWriter, err error) {
	var p problem
	var issue application.Problem
	switch {
	case errors.Is(err, errReceived):
		send(w, http.StatusOK, Record{"success": true, "duplicate": true})
		return
	case errors.As(err, &issue):
		p.Code = issue.Code
		p.Message = issue.Message
		switch issue.Code {
		case "PRECONDITION_REQUIRED":
			p.Status = 428
		case "PRECONDITION_FAILED":
			p.Status = 412
		case "NOT_FOUND":
			p.Status = 404
		case "AUTHENTICATION_ERROR":
			p.Status = 401
		case "AUTHORIZATION_ERROR":
			p.Status = 403
		case "BUSINESS_RULE_ERROR":
			p.Status = 422
		case "PAYLOAD_TOO_LARGE":
			p.Status = 413
		case "RATE_LIMITED":
			p.Status = 429
		default:
			p.Status = 400
		}
	case errors.Is(err, ErrNotFound):
		p = problem{404, "NOT_FOUND", err.Error()}
	case errors.Is(err, ErrConflict):
		p = problem{409, "CONFLICT", err.Error()}
	default:
		slog.Error("request failed", "errorType", fmt.Sprintf("%T", err))
		p = problem{500, "SYSTEM_ERROR", "An unexpected error occurred."}
	}
	details := []string{}
	if issue.Field != "" {
		if issue.Code == "VALIDATION_ERROR" {
			details = strings.Split(issue.Field, ",")
		} else {
			details = append(details, issue.Field)
		}
	}
	if problemDetails(w, p, details) {
		return
	}
	send(w, p.Status, Record{"success": false, "message": p.Message, "error": Record{"code": p.Code, "details": details}})
}

type api struct {
	service application.Service
	auth    Auth
	budgets loginBudgets
}

const defaultPrefix = "/api/v1"

var validPrefix = regexp.MustCompile(`^(/[A-Za-z0-9_-]+)+$`)

func apiPrefix() string {
	prefix := strings.TrimRight(os.Getenv("API_PREFIX"), "/")
	if prefix == "" {
		return defaultPrefix
	}
	if !validPrefix.MatchString(prefix) || strings.HasPrefix(prefix+"/", "/docs/") {
		panic("invalid API_PREFIX")
	}
	return prefix
}

func routePath(prefix, path string) string {
	return prefix + strings.TrimPrefix(path, defaultPrefix)
}

// Rewrite path keys only. Example payloads and authored descriptions may
// contain the original prefix as ordinary data.
func apiDocument(prefix string, docs []byte) []byte {
	if prefix == defaultPrefix || len(docs) == 0 {
		return docs
	}
	var document map[string]json.RawMessage
	var paths map[string]json.RawMessage
	if json.Unmarshal(docs, &document) != nil || json.Unmarshal(document["paths"], &paths) != nil {
		return docs
	}
	updated := make(map[string]json.RawMessage, len(paths))
	for path, raw := range paths {
		updated[routePath(prefix, path)] = raw
	}
	document["paths"], _ = json.Marshal(updated)
	b, _ := json.Marshal(document)
	return b
}

// ActionMiddleware is keyed by module key and then by action name.
// It runs after authorization and before body decoding.
type ActionMiddleware map[string]map[string][]func(http.Handler) http.Handler
type accessKey struct{}

func Handler(repo Repository, modules []Module, auth Auth, docs []byte, layers ...ActionMiddleware) http.Handler {
	configureTenant(&auth)
	for _, m := range modules {
		if m.Enterprise {
			scope, ok := repo.(interface{ EnterpriseScope(string, string) bool })
			if auth.Authority == nil || !ok || !scope.EnterpriseScope(auth.Authority.Scope()) {
				return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					send(w, 503, Record{"success": false, "message": "Enterprise configuration required."})
				})
			}
		}
	}
	if auth.Authority != nil {
		auth.Dev = false
		auth.PrivateCache = os.Getenv("KIMEPOP_PRIVATE_CACHE") == "true"
		auth.Revocations, _ = repo.(application.Revocations)
		auth.DirectoryClient = os.Getenv("KIMEPOP_SCIM_CLIENT")
	}
	if raw := os.Getenv("KIMEPOP_ACCOUNT_POLICY"); raw != "" {
		var p application.AccountPolicy
		dec := json.NewDecoder(strings.NewReader(raw))
		dec.DisallowUnknownFields()
		if schema.CheckJSON([]byte(raw)) != nil || dec.Decode(&p) != nil || !p.Valid() || auth.Authority != nil {
			panic("invalid local account policy")
		}
		auth.Accounts = &p
	}
	if auth.Accounts != nil {
		auth.Sessions = repo
		auth.SessionTenant = os.Getenv("TENANT_ID")
		auth.SessionPurpose = os.Getenv("SERVICE_PURPOSE")
		if auth.Accounts.PasskeyOrigin != "" {
			auth.Passkeys = passkeyAdapter(auth.Accounts.PasskeyOrigin)
		}
	}
	a := api{service: application.New(repo, modules, auth).WithDocumentVerifier(localDocumentReceipts{}), auth: auth}
	a.budgets, _ = repo.(loginBudgets)
	policy := trafficConfig(repo, auth)
	transfers := make(chan struct{}, 4)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", releaseStatus(func(w http.ResponseWriter, r *http.Request) { send(w, 200, Record{"success": true, "message": "OK"}) }))
	mux.HandleFunc("GET /ready", releaseStatus(readiness(repo)))
	prefix := apiPrefix()
	mountDocs(mux, apiDocument(prefix, docs))
	mountPortal(mux, repo, modules, auth, prefix)
	links := mountLinks(mux, repo, modules, prefix)
	if auth.DirectoryClient != "" {
		scope, ok := repo.(interface{ EnterpriseScope(string, string) bool })
		if auth.Authority == nil || !ok || !scope.EnterpriseScope(auth.Authority.Scope()) {
			panic("directory requires scoped enterprise storage")
		}
		a.mountDirectory(mux)
	}
	for _, m := range modules {
		if m.IAM && m.Key == "users" && auth.Authority == nil {
			a.mountAuth(mux, prefix)
		}
		// Resolve the longest module prefix first. A child update and its
		// parent's archive would otherwise be ambiguous to a single ServeMux.
		routes := http.NewServeMux()
		base := routePath(prefix, m.Path)
		mux.Handle(base, options(routes))
		mux.Handle(base+"/", options(routes))
		compat := nodeCompatible(m, os.Getenv("KIMEPOP_NODE_COMPAT_MODULES"))
		routesToMount := m.Routes
		if os.Getenv("KIMEPOP_ACTION_HINTS") == "true" {
			routesToMount = slices.Clone(m.Routes)
			for _, r := range m.Routes {
				if r.Action == "find" && r.Method == "GET" {
					r.Path += "/available-actions"
					if !slices.ContainsFunc(m.Routes, func(other schema.Route) bool { return other.Method == "GET" && other.Path == r.Path }) {
						routesToMount = append(routesToMount, r)
					}
				}
			}
		}
		for idx, route := range routesToMount {
			hints := idx >= len(m.Routes)
			if strings.TrimSpace(route.Permission) == "" {
				continue
			}
			var next http.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				caller, ok := r.Context().Value(accessKey{}).(access)
				if !ok {
					fail(w, forbidden)
					return
				}
				omitTotal := false
				if route.Action == "list" {
					w.Header().Add("Vary", "Prefer")
					prefs := r.Header.Values("Prefer")
					omitTotal = !compat && len(prefs) == 1 && strings.EqualFold(strings.TrimSpace(prefs[0]), "count=none")
				}
				var data any
				var meta Record
				var err error
				if m.Release != nil && route.Action == "downloadFile" && (r.Method != "GET" || len(r.Header.Values("Range")) > 0 || len(r.Header.Values("If-Range")) > 0) {
					fail(w, forbidden)
					return
				}
				if hints {
					w.Header().Set("Cache-Control", "private, no-store")
					data, meta, err = a.service.Execute(r.Context(), application.Request{ActionHints: true, Module: m, Route: route, Actor: caller.actor, Grants: caller.grants, ID: r.PathValue(m.ID)})
				} else {
					data, meta, err = a.execute(r, m, route, caller, omitTotal, compat)
				}
				if err != nil && validationFailure(w, r, err) {
					return
				}
				if errors.Is(err, ErrNotFound) {
					err = application.Problem{Code: "NOT_FOUND", Message: m.Label() + " not found"}
				}
				if err != nil {
					fail(w, err)
					return
				}
				if m.FileAction(route.Action) && route.Action == "downloadFile" {
					f := data.(application.Attachment)
					if m.Release != nil {
						a.controlledDownload(w, r, application.Request{Module: m, Route: route, ID: r.PathValue(m.ID), Actor: caller.actor, Grants: caller.grants, Attachment: f})
					} else {
						download(w, "application/octet-stream", f.Info.Name, f.Body)
					}
					return
				}
				if m.AuditTrail && route.Action == "auditExport" {
					payload, err := json.Marshal(data)
					if err != nil {
						fail(w, err)
						return
					}
					w.Header().Set("Cache-Control", "no-store")
					download(w, "application/json", m.Entity+"-audit.json", payload)
					return
				}
				if m.ExportAction(route.Action) {
					exportCSV(w, m, data.([]Record), meta, r.Header.Get("Prefer") == "respond-stream")
					return
				}
				if omitTotal {
					w.Header().Set("Preference-Applied", "count=none")
				}
				if route.Action == "find" || route.Action == "list" || route.Action == "lookup" || route.Action == "create" || route.Action == "update" {
					tag := auth.ResponseTag(m.Key, caller.actor, caller.grants, data)
					if meta != nil {
						tag = auth.ResponseTag(m.Key, caller.actor, caller.grants, []any{data, meta})
					}
					w.Header().Set("ETag", tag)
					if route.Method == "GET" {
						if v := r.Header.Get("If-Match"); v != "" && !application.Matches(v, tag, false) {
							fail(w, application.Problem{Code: "PRECONDITION_FAILED", Message: "Record precondition failed"})
							return
						}
						if auth.PrivateCache && m.PrivacySubject == "" && !m.IAM && !m.AuditReads && r.Header.Get("X-Privacy-Request") == "" {
							w.Header().Set("Cache-Control", "private, no-cache")
							w.Header().Add("Vary", "Authorization")
						}
						if application.Matches(r.Header.Get("If-None-Match"), tag, true) {
							w.WriteHeader(304)
							return
						}
					}
				}
				code := 200
				if route.Action == "create" || m.Files && route.Action == "uploadFile" {
					code = 201
				}
				if m.CustomActions[route.Action].Async {
					code = http.StatusAccepted
				}
				result := Record{"success": true, "message": route.Message, "data": data}
				if meta != nil {
					result["meta"] = meta
				}
				send(w, code, result)
			})
			for _, layer := range slices.Backward(layers) {
				wrappers := layer[m.Key][route.Action]
				if m.ValidateCreate && route.Action == "validateCreate" {
					wrappers = slices.Concat(layer[m.Key]["create"], wrappers)
				}
				if m.Unarchive && route.Action == "unarchive" {
					wrappers = slices.Concat(layer[m.Key]["restore"], wrappers)
				}
				for _, wrap := range slices.Backward(wrappers) {
					next = wrap(next)
				}
			}
			routes.HandleFunc(route.Method+" "+routePath(prefix, route.Path), func(w http.ResponseWriter, r *http.Request) {
				if auth.PrivateCache || m.PrivacySubject != "" {
					w.Header().Set("Cache-Control", "no-store")
				}
				limit := int64(1 << 20)
				if m.Files && route.Action == "uploadFile" {
					limit = application.MaxFileBytes + (64 << 10)
				}
				if policy.MaxBody > 0 {
					limit = min(limit, int64(policy.MaxBody))
				}
				capBytes, scoped := policy.PayloadLimits[route.Permission]
				if scoped {
					limit = min(limit, capBytes)
				}
				if (scoped || policy.MaxBody > 0) && r.ContentLength > limit {
					fail(w, application.Problem{Code: "PAYLOAD_TOO_LARGE", Message: "Payload too large"})
					return
				}
				r.Body = http.MaxBytesReader(w, r.Body, limit)
				// Enforce the same cap for streamed requests before signing or dispatch.
				if scoped && r.ContentLength < 0 {
					body, err := io.ReadAll(r.Body)
					if err != nil {
						var oversized *http.MaxBytesError
						if errors.As(err, &oversized) {
							fail(w, application.Problem{Code: "PAYLOAD_TOO_LARGE", Message: "Payload too large"})
						} else {
							fail(w, bad("Invalid request body"))
						}
						return
					}
					r.Body = io.NopCloser(bytes.NewReader(body))
				}
				caller, err := policy.authenticate(a.auth, r, m, route)
				if policy.AuditDenials && caller.actor != nil {
					status := &responseStatus{ResponseWriter: w}
					w = status
					defer func() {
						if status.code == http.StatusForbidden {
							if e := a.service.AuditDenial(r.Context(), caller.actor, m.Key, route.Action, route.Permission); e != nil {
								slog.Error("authorization audit unavailable", "module", m.Key, "action", route.Action)
							}
						}
					}()
				}
				if err != nil {
					fail(w, err)
					return
				}
				if m.Files && route.Action == "uploadFile" && !a.service.CanReadParent(m, caller.actor, caller.grants) {
					fail(w, forbidden)
					return
				}

				if m.FileAction(route.Action) || m.ExportAction(route.Action) {
					w.Header().Set("Cache-Control", "no-store")
					select {
					case transfers <- struct{}{}:
						defer func() { <-transfers }()
					default:
						w.Header().Set("Retry-After", "1")
						fail(w, application.Problem{Code: "RATE_LIMITED", Message: "Transfer capacity reached"})
						return
					}
				}
				request, err := links.bind(w, r, a.auth, caller, m, route)
				if err != nil {
					fail(w, err)
					return
				}
				if len(request.Header.Values(attemptHeader)) > 0 {
					request, err = bindPortalAttempt(request, a.auth, caller, m, route)
					if err != nil {
						fail(w, err)
						return
					}
				}
				policy.guard(w, request, caller, m, route, next)
			})
		}
	}
	if os.Getenv("METRICS_ENABLED") == "true" {
		return links.startWorker(middleware(withMetrics(a.auth, repo, restVersions(prefix, mux))))
	}
	return links.startWorker(middleware(restVersions(prefix, mux)))
}

func (a api) execute(r *http.Request, m Module, route schema.Route, caller access, omitTotal, compat bool) (result any, meta Record, resultErr error) {
	ctx, finish := telemetry.Begin(r.Context(), "usecase", m.Key+"."+route.Action)
	defer func() { finish(resultErr) }()
	r = r.WithContext(ctx)
	if len(r.Header.Values("X-Read-Consistency")) > 1 {
		return nil, nil, bad("Repeated read consistency")
	}
	if len(r.Header.Values("X-Export-After")) > 1 {
		return nil, nil, bad("Repeated export cursor")
	}
	req := application.Request{ExportAfter: r.Header.Get("X-Export-After"), Consistency: r.Header.Get("X-Read-Consistency"), Module: m, Route: route, Actor: caller.actor, Grants: caller.grants, ID: r.PathValue(m.ID), OmitTotal: omitTotal}
	req.LiveSession = caller.liveSession
	if err := a.bindExpiry(r, &req); err != nil {
		return nil, nil, err
	}
	for _, header := range []string{"Idempotency-Key", "If-Match", "If-None-Match"} {
		if values := r.Header.Values(header); len(values) > 1 || len(values) == 1 && strings.TrimSpace(values[0]) == "" {
			return nil, nil, bad("Invalid " + header)
		}
	}
	if d := m.RequiredDelegation(route.Action); d != nil {
		ids := r.Header.Values("X-Kimepop-Delegation")
		user, _ := caller.actor["userId"].(string)
		if len(ids) != 1 || user == "" || a.auth.Dev || route.Bulk || strings.HasPrefix(user, "service:") || !slices.Contains(caller.grants, "purpose:"+d.Purpose) {
			return nil, nil, forbidden
		}
		tenant, org, scopeErr := checkedScope(a.auth, r, caller, d.Purpose)
		if scopeErr != nil || org != "" {
			return nil, nil, forbidden
		}
		if tenant == "" {
			tenant = "default"
		}
		grant, checkErr := integration.ReadMandate(r.Context(), d.Provider, d.Collection, d.Module+"Id", ids[0], d.TimeoutMS)
		if checkErr != nil || grant.Tenant != tenant || grant.Status != "active" || grant.Archived == nil || *grant.Archived {
			return nil, nil, forbidden
		}
		req.Delegation = &application.Mandate{Subject: grant.Delegate, Resource: grant.Resource, Operation: grant.Operation, Purpose: grant.Purpose, From: grant.ValidFrom, Until: grant.ValidUntil}
	}
	if ids := r.Header.Values("X-Privacy-Request"); len(ids) > 0 {
		if len(ids) != 1 || len(ids[0]) == 0 || len(ids[0]) > 128 || m.PrivacySubject == "" || r.Header.Get("If-None-Match") != "" || route.Method == "GET" && r.Header.Get("If-Match") != "" {
			return nil, nil, bad("Invalid privacy request")
		}
		req.PrivacyRequest = ids[0]
	}
	if route.Method != "GET" {
		req.Match = r.Header.Get("If-Match")
		req.NoneMatch = r.Header.Get("If-None-Match")
		if m.IdempotencySeconds > 0 || m.ReplayWindow(route.Action) > 0 {
			req.IdempotencyKey = r.Header.Get("Idempotency-Key")
		}
		if (req.Match != "" || req.NoneMatch != "") && (req.ID == "" || m.FileAction(route.Action)) {
			return nil, nil, bad("Unsupported precondition")
		}
	}
	if custom, ok := m.CustomActions[route.Action]; ok && custom.Target == "query" {
		input, err := queryInput(r, custom)
		if err != nil {
			return nil, nil, err
		}
		if compat {
			nodeInputs(custom.Input, input)
		}
		req.Items = []Record{input}
		return a.service.Execute(r.Context(), req)
	}
	values, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return nil, nil, bad("Malformed query")
	}
	req.Query = application.Parameters(values)
	if compat && (route.Action == "lookup" || route.Action == "list") && req.ExportAfter == "" {
		nodeQuery(m, route.Action, req.Query)
		req.LegacyPagination = route.Action == "list"
	}
	if m.FileAction(route.Action) {
		if len(values) > 0 {
			return nil, nil, bad("Unexpected file parameters")
		}
		req.Attachment.Info.ID = r.PathValue("attachmentKey")
		if route.Action == "uploadFile" {
			req.UploadParentVersion, err = uploadParentVersion(r)
			if err != nil {
				return nil, nil, err
			}
			req.Attachment, err = upload(r)
			if err != nil {
				return nil, nil, err
			}
			return a.service.Execute(r.Context(), req)
		}
	}
	if route.Method != "GET" {
		media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if media == "application/json-patch+json" || media == "application/merge-patch+json" {
			if route.Action != "update" || route.Bulk || m.IAM {
				return nil, nil, bad("Unsupported patch target")
			}
			if media == "application/json-patch+json" {
				if !m.JSONPatch || decode(r, &req.Patch) != nil || len(req.Patch) < 1 || len(req.Patch) > 64 {
					return nil, nil, bad("Invalid JSON patch")
				}
				req.Items = []Record{{}}
			} else {
				var fields Record
				if err := decode(r, &fields); err != nil || fields == nil {
					return nil, nil, bad("Invalid merge patch")
				}
				req.Merge = true
				req.Items = []Record{fields}
			}
			return a.service.Execute(r.Context(), req)
		}
		items, err := requestItems(r, m, route)
		if err != nil {
			return nil, nil, err
		}
		if compat && (route.Action == "create" || route.Action == "update") {
			req.OrderedBatch = route.Bulk && route.Action == "create"
			for _, item := range items {
				nodeInputs(m.Fields, item)
			}
		}
		req.Items = items
	}
	if req.Expiry != nil && (len(req.Items) != 1 || len(req.Items[0]) != 3 || req.Items[0]["version"] == nil ||
		req.Items[0]["reason"] != "Scheduled expiry" || req.Items[0]["status"] != "expired") {
		return nil,nil,forbidden
	}
	return a.service.Execute(r.Context(), req)
}

func decode(r *http.Request, out any) error {
	raw, err := io.ReadAll(r.Body)
	if err != nil || schema.CheckJSON(raw) != nil || json.Unmarshal(raw, out) != nil {
		return bad("Invalid JSON body")
	}
	return nil
}

// Only signed release builds set this linker variable.
var releaseCommit string

func releaseStatus(handler http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// Health and readiness can change independently of the release.
		w.Header().Set("Cache-Control", "no-store")
		if releaseCommit != "" {
			w.Header().Set("X-Kimepop-Revision", releaseCommit)
		}
		handler(w, r)
	}
}
