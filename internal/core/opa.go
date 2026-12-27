package core

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// NewOPAPolicy adds a route-level veto. Local permission checks run first,
// and record authorization still runs on each access in the application.
func NewOPAPolicy(modules []Module, endpoint string, config *tls.Config) (ActionMiddleware, error) {
	u, err := url.Parse(endpoint)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !strings.HasPrefix(u.Path, "/v1/data/") || config == nil || config.InsecureSkipVerify {
		return nil, errors.New("expected trusted HTTPS policy endpoint")
	}
	client := http.Client{Transport: &http.Transport{TLSClientConfig: config.Clone()}, Timeout: 2 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	allowed := func(r *http.Request, module string, route schema.Route) bool {
		caller, ok := r.Context().Value(accessKey{}).(access)
		if !ok || caller.actor["userId"] == nil {
			return false
		}
		input := Record{"module": module, "permission": route.Permission, "action": route.Action}
		for _, k := range []string{"userId", "tenantId", "principalType", "purpose"} {
			if v, ok := caller.actor[k].(string); ok {
				input[k] = v
			}
		}
		raw, err := json.Marshal(Record{"input": input})
		if err != nil {
			return false
		}
		req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, endpoint, bytes.NewReader(raw))
		if err != nil {
			return false
		}
		req.Header.Set("Content-Type", "application/json")
		res, err := client.Do(req)
		if err != nil {
			return false
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return false
		}
		body, err := io.ReadAll(io.LimitReader(res.Body, 16385))
		var decision map[string]json.RawMessage
		return err == nil && len(body) <= 16384 && schema.CheckJSON(body) == nil && json.Unmarshal(body, &decision) == nil && string(decision["result"]) == "true"
	}
	layer := ActionMiddleware{}
	for _, m := range modules {
		layer[m.Key] = map[string][]func(http.Handler) http.Handler{}
		for _, route := range m.Routes {
			layer[m.Key][route.Action] = []func(http.Handler) http.Handler{func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if !allowed(r, m.Key, route) {
						fail(w, forbidden)
						return
					}
					next.ServeHTTP(w, r)
				})
			}}
		}
	}
	return layer, nil
}
