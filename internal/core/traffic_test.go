package core

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestTrafficBudgets(t *testing.T) {
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, scope := range []string{"perUser", "perService", "perTenant", "perEndpoint"} {
		t.Run(scope, func(t *testing.T) {
			t.Setenv("KIMEPOP_TRAFFIC_POLICY", fmt.Sprintf(`{"%s":1}`, scope))
			check := func(name, tenant, path string, code int) {
				t.Helper()
				caller := access{actor: Record{"userId": name, "tenantId": tenant}}
				if scope == "perService" {
					caller.actor["principalType"] = "service"
				}
				w := httptest.NewRecorder()
				trafficConfig(db, Auth{}).guard(w, httptest.NewRequest("GET", path, nil), caller, Module{}, schema.Route{Method: "GET", Path: path}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
				if w.Code != code {
					t.Fatal(w.Code, code)
				}
			}
			check("one", "east", "/shop", 204)
			check("one", "east", "/shop", 429)
			check("one", "west", "/shop", 204)
			if scope == "perTenant" {
				check("two", "east", "/other", 429)
			} else if scope == "perEndpoint" {
				check("two", "east", "/shop", 429)
				check("one", "east", "/other", 204)
			} else {
				check("two", "east", "/shop", 204)
			}
		})
	}
	t.Setenv("KIMEPOP_TRAFFIC_POLICY", `{"timeoutMs":10,"concurrency":1}`)
	p := trafficConfig(db, Auth{})
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/shop", nil)
	p.guard(w, r, access{}, Module{}, schema.Route{}, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		nested := httptest.NewRecorder()
		p.guard(nested, r, access{}, Module{}, schema.Route{}, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Fatal("concurrency") }))
		if nested.Code != 429 {
			t.Fatal("not rate limited")
		}
		select {
		case <-r.Context().Done():
			if r.Context().Err() != context.DeadlineExceeded {
				t.Fatal("missing timeout")
			}
		case <-time.After(time.Second):
			t.Fatal("unbounded request")
		}
	}))
	if len(p.slots) != 0 {
		t.Fatal("leaked slot")
	}
}
func TestCredentialExpiry(t *testing.T) {
	key := rand.Text() + rand.Text()
	t.Setenv("KIMEPOP_API_KEYS", fmt.Sprintf(`{"old":{"digest":"%x","permissions":["shop:read"],"expires":1},"new":{"digest":"%x","permissions":["shop:read"],"expires":%d}}`, sha256.Sum256([]byte(key)), sha256.Sum256([]byte(key)), time.Now().Unix()+60))
	p := trafficConfig(nil, Auth{})
	for _, name := range []string{"old", "new"} {
		r := httptest.NewRequest("GET", "/shop", nil)
		r.Header.Set("Authorization", "ApiKey "+name+"."+key)
		_, err := p.authenticate(Auth{}, r, Module{}, schema.Route{Permission: "shop:read"})
		if (name == "new") != (err == nil) {
			t.Fatal("credential", name, err)
		}
	}
}
