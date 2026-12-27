package scaffold

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"github.com/golang-jwt/jwt/v5"
)

const rightsSpec = `{"name":"shop","privacySubject":"member","customActions":{"process":{"consentNotice":"terms-v1","event":"PROCESSED"}},"fields":{"member":{"type":"string","immutable":true,"required":true},"name":"string!","code":"string","memo":{"type":"string","internal":true}}}`

func TestRightsRoutes(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "billing", "--enterprise")
	t.Chdir("billing")
	run(t, true, "m", "shop")
	path := "internal/modules/shop/shop.spec.json"
	for _, bad := range []string{strings.Replace(rightsSpec, "true", "false", 1), strings.Replace(rightsSpec, "member", "unknown", 1), strings.Replace(rightsSpec, "terms-v1", "x", 1)} {
		write(t, path, bad)
		run(t, false, "g")
	}
	write(t, path, rightsSpec)
	run(t, true, "g")
	if output, err := exec.Command("go", "test", "./...").CombinedOutput(); err != nil {
		t.Fatalf("generated service: %s", output)
	}
	docs := read(t, "internal/modules/openapi.json")
	for _, v := range []string{"/privacy/requests", "/privacy/decisions", "/privacy/consent", "X-Privacy-Request", "shop:privacyReview", "withdraw"} {
		if !strings.Contains(docs, v) {
			t.Error("missing", v)
		}
	}
}

func TestRightsWorkflow(t *testing.T) {
	s, err := parseSpec([]byte(rightsSpec), false)
	if err != nil {
		t.Fatal(err)
	}
	def, err := compile("shop", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	def.Enterprise = true
	m := core.Module{Module: def, Apply: func(string, core.Record, core.Record, core.Record) error { return nil }, Authorize: func(actor core.Record, op string, row core.Record) bool { return actor["userId"] != "blocked" }, Validate: func(core.Record) error { return nil }}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m}, store.WithScope("north", "billing"), store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = db.Transaction(t.Context(), func(tx app.Tx) error {
		for _, id := range []string{"one", "two", "archived"} {
			if err := tx.Save("shop", id, 1, app.Record{"shopId": id, "version": 1, "member": "owner", "name": "before", "memo": "private", "isArchived": id == "archived", "createdBy": app.Record{"userId": "maker"}, "lastModifiedBy": app.Record{"userId": "maker"}}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	pub, key, _ := ed25519.GenerateKey(nil)
	keys, _ := json.Marshal(map[string]string{"a": base64.RawURLEncoding.EncodeToString(pub)})
	auth := core.Auth{Issuer: "issuer", Audience: "billing"}
	auth.Authority, err = identity.NewAuthority(auth.Issuer, auth.Audience, "north", "invoicing", "", keys)
	if err != nil {
		t.Fatal(err)
	}
	h := core.Handler(db, []core.Module{m}, auth, nil)
	call := func(want int, who, method, path, body, reference string) object {
		t.Helper()
		grants := []string{"shop:read", "shop:update", "shop:delete", "shop:privacyRequest", "shop:privacyReview", "shop:consent", "shop:process"}
		if who == "unlicensed" {
			grants = []string{"shop:read"}
		}
		now := time.Now().Unix()
		tok := jwt.NewWithClaims(jwt.SigningMethodEdDSA, jwt.MapClaims{"iss": "issuer", "aud": "billing", "principalType": "human", "sub": who, "tenantId": "north", "purpose": "invoicing", "iat": now, "exp": now + 120, "jti": "test", "amr": []string{"mfa"}, "permissions": grants})
		tok.Header["kid"] = "a"
		signed, err := tok.SignedString(key)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, shopPath+"/"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+signed)
		if reference != "" {
			req.Header.Set("X-Privacy-Request", reference)
			if method == "GET" && body == "conditional" {
				req.Header.Set("If-Match", "bad")
			}
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want || strings.Contains(w.Body.String(), "private") {
			t.Fatalf("%s %s got %d want %d", method, path, w.Code, want)
		}
		var res struct{ Data object }
		if want == 200 && json.Unmarshal(w.Body.Bytes(), &res) != nil {
			t.Fatal("missing reply")
		}
		return res.Data
	}
	consent := func(code int, who, decision string, version int) object {
		t.Helper()
		return call(code, who, "POST", "one/privacy/consent", fmt.Sprintf(`{"decision":"%s","notice":"terms-v1","version":%d}`, decision, version), "")
	}
	call(403, "operator", "PATCH", "one/process", "{}", "")
	consent(403, "stranger", "grant", 0)
	if consent(200, "owner", "grant", 0)["version"] != float64(1) {
		t.Fatal("consent version")
	}
	call(200, "operator", "PATCH", "one/process", "{}", "")
	consent(409, "owner", "withdraw", 0)
	if consent(200, "owner", "withdraw", 1)["state"] != "withdrawn" {
		t.Fatal("withdraw")
	}
	call(403, "other", "PATCH", "one/process", "{}", "")
	submit := func(code int, who, id, kind, field string) string {
		t.Helper()
		r := call(code, who, "POST", id+"/privacy/requests", fmt.Sprintf(`{"kind":"%s","reference":"CASE-123","field":"%s"}`, kind, field), "")
		ref, _ := r["requestId"].(string)
		if code == 200 && ref == "" {
			t.Fatal("missing request")
		}
		return ref
	}
	decide := func(code int, who, id, ref, state string) {
		t.Helper()
		call(code, who, "POST", id+"/privacy/decisions", fmt.Sprintf(`{"requestId":"%s","decision":"%s","reference":"CASE-124"}`, ref, state), "")
	}
	submit(403, "stranger", "one", "access", "")
	submit(400, "owner", "one", "correction", "memo")
	ref := submit(200, "owner", "one", "access", "")
	call(403, "owner", "GET", "one", "", ref)
	for _, who := range []string{"unlicensed", "owner", "blocked"} {
		decide(403, who, "one", ref, "approve")
	}
	decide(403, "reviewer", "two", ref, "approve")
	decide(200, "reviewer", "one", ref, "approve")
	call(403, "stranger", "GET", "one", "", ref)
	call(400, "owner", "GET", "one", "conditional", ref)
	if call(200, "owner", "GET", "one", "", ref)["name"] != "before" {
		t.Fatal("access")
	}
	call(403, "owner", "GET", "one", "", ref)
	stale := submit(200, "owner", "one", "access", "")
	decide(200, "reviewer", "one", stale, "approve")
	ref = submit(200, "owner", "one", "correction", "name")
	decide(200, "reviewer", "one", ref, "approve")
	call(403, "officer", "PATCH", "one", `{"code":"wrong"}`, ref)
	call(400, "officer", "PATCH", "one", `{"name":55}`, ref)
	call(200, "officer", "PATCH", "one", `{"name":"after"}`, ref)
	call(403, "officer", "PATCH", "one", `{"name":"again"}`, ref)
	call(403, "owner", "GET", "one", "", stale)
	ref = submit(200, "owner", "archived", "erasure", "")
	decide(200, "reviewer", "archived", ref, "reject")
	call(403, "officer", "DELETE", "archived", `{"reason":"approved"}`, ref)
	ref = submit(200, "owner", "archived", "erasure", "")
	decide(200, "reviewer", "archived", ref, "approve")
	call(403, "reviewer", "DELETE", "archived", `{"reason":"approved"}`, ref)
	configure := func(raw string) {
		t.Helper()
		if err := db.ConfigureTenant(t.Context(), []byte(raw)); err != nil {
			t.Fatal(err)
		}
	}
	configure(`{"tenant":"north","service":"billing","operator":"legal","reason":"SET-101","version":1,"state":"active","holds":[{"module":"shop","id":"archived","reference":"HOLD-01"}]}`)
	call(422, "officer", "DELETE", "archived", `{"reason":"approved"}`, ref)
	configure(`{"tenant":"north","service":"billing","operator":"counsel","reason":"END-101","version":2,"state":"active","releaseHolds":["HOLD-01"]}`)
	call(200, "officer", "DELETE", "archived", `{"reason":"approved"}`, ref)
	var n int
	if err = db.QueryRow("SELECT count(*) FROM kp_audit WHERE module='_kp_privacy'").Scan(&n); err != nil || n != 15 {
		t.Fatal("audit events", n, err)
	}
}
