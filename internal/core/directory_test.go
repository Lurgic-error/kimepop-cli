package core

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"github.com/golang-jwt/jwt/v5"
)

func TestDirectoryProvisioning(t *testing.T) {
	t.Setenv("KIMEPOP_SCIM_CLIENT", "provisioner")
	pub, key, _ := ed25519.GenerateKey(nil)
	keys, _ := json.Marshal(map[string]string{"current": base64.RawURLEncoding.EncodeToString(pub)})
	auth := Auth{Issuer: "authority", Audience: "billing"}
	var err error
	auth.Authority, err = identity.NewAuthority("authority", "billing", "north", "service", "provisioner other", keys)
	if err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil, store.WithScope("north", "billing"), store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var m Module
	m.Key, m.ID, m.Path, m.Enterprise = "ticket", "ticketId", "/api/v1/tickets", true
	m.Authorize = func(a Record, _ string, _ Record) bool { return a["directoryId"] != nil }
	m.Routes = []schema.Route{{Method: "GET", Action: "list", Path: m.Path, Permission: "ticket:read"}}
	h := Handler(db, []Module{m}, auth, nil)
	token := func(who, kind string, scopes ...string) string {
		now := time.Now().Unix()
		tok := jwt.NewWithClaims(jwt.SigningMethodEdDSA, jwt.MapClaims{"iss": "authority", "aud": "billing", "principalType": kind, "sub": who, "tenantId": "north", "purpose": "service", "iat": now - 10, "exp": now + 120, "jti": "fixture", "amr": []string{"mfa"}, "permissions": scopes})
		tok.Header["kid"] = "current"
		raw, err := tok.SignedString(key)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	const base = "/scim/v2/Users"
	call := func(want int, raw, method, path, body, match string) Record {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+raw)
		r.Header.Set("Content-Type", "application/scim+json")
		if match != "" {
			r.Header.Set("If-Match", match)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s got %d want %d", method, path, w.Code, want)
		}
		if !strings.HasPrefix(path, base) {
			return nil
		}
		if w.Header().Get("Cache-Control") != "no-store" || !strings.HasPrefix(w.Header().Get("Content-Type"), "application/scim+json") {
			t.Fatal("SCIM headers")
		}
		if want == 204 {
			return nil
		}
		var response Record
		if json.Unmarshal(w.Body.Bytes(), &response) != nil || response["schemas"] == nil {
			t.Fatal("invalid SCIM response")
		}
		if want == 201 && w.Header().Get("Location") != base+"/"+response["id"].(string) {
			t.Fatal("location")
		}
		if tag := w.Header().Get("ETag"); tag != "" {
			response["etag"] = tag
		}
		return response
	}
	worker := token("provisioner", "service", "directory:write", "directory:read")
	human := token("remote-id", "human", "ticket:read", "directory:write", "directory:read")
	const payload = `{"schemas":["urn:ietf:params:scim:schemas:core:2.0:User"],"externalId":"remote-id","userName":"employee","active":true}`
	const patch = `{"schemas":["urn:ietf:params:scim:api:messages:2.0:PatchOp"],"Operations":[{"op":"replace","path":"active","value":false}]}`
	call(401, human, "GET", m.Path, "", "")
	call(403, token("other", "service", "directory:write"), "POST", base, payload, "")
	call(403, token("provisioner", "service", "directory:read"), "POST", base, payload, "")
	call(400, worker, "POST", base, strings.Replace(payload, "true", "true,\"roles\":[\"admin\"]", 1), "")
	created := call(201, worker, "POST", base, payload, "")
	path := base + "/" + created["id"].(string)
	etag := created["etag"].(string)
	call(409, worker, "POST", base, payload, "")
	call(409, worker, "POST", base, strings.NewReplacer("employee", "EMPLOYEE", "remote-id", "another").Replace(payload), "")
	call(200, human, "GET", m.Path, "", "")
	call(403, human, "GET", base, "", "")
	for _, f := range []string{`userName eq "Employee"`, `externalId eq "remote-id"`} {
		list := call(200, worker, "GET", base+"?filter="+url.QueryEscape(f), "", "")
		if list["totalResults"] != float64(1) || len(list["Resources"].([]any)) != 1 {
			t.Fatal("sync query")
		}
	}
	call(400, worker, "GET", base+"?filter=unsupported", "", "")
	call(400, worker, "PATCH", path, strings.Replace(patch, "active", "roles", 1), etag)
	call(412, worker, "PATCH", path, patch, `W/"0"`)
	call(200, worker, "PATCH", path, patch, etag)
	call(401, human, "GET", m.Path, "", "")
	state := call(200, worker, "GET", path, "", "")
	if state["active"] != false {
		t.Fatal("suspension")
	}
	call(200, worker, "PUT", path, payload, state["etag"].(string))
	call(401, human, "GET", m.Path, "", "")
	call(204, worker, "DELETE", path, "", "")
	call(404, worker, "GET", path, "", "")
	if call(200, worker, "GET", base, "", "")["totalResults"] != float64(0) {
		t.Fatal("deleted user visible")
	}
	second := strings.NewReplacer("employee", "client@example.invalid", "remote-id", "other-id").Replace(payload)
	call(201, worker, "POST", base, second, "")
	page := call(200, worker, "GET", base+"?startIndex=1&count=0", "", "")
	if page["totalResults"] != float64(1) || len(page["Resources"].([]any)) != 0 {
		t.Fatal("bad pagination")
	}
	for _, query := range []string{"count=-1", "unknown=1", "count=1&count=1"} {
		call(400, worker, "GET", base+"?"+query, "", "")
	}
	call(400, worker, "POST", base, strings.Replace(second, "true", "null", 1), "")
	r := httptest.NewRequest("GET", base, nil)
	r.Header.Add("Authorization", "Bearer "+worker)
	r.Header.Add("Authorization", "Bearer "+human)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 401 {
		t.Fatal("ambiguous principal")
	}
	var n int
	if err = db.QueryRow("SELECT count(*) FROM kp_audit WHERE module='_kp_directory' AND event NOT LIKE '%employee%' AND event NOT LIKE '%remote-id%'").Scan(&n); err != nil || n != 5 {
		t.Fatal("directory audit", n, err)
	}
}
