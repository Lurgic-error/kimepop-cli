package scaffold

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestTrafficPolicy(t *testing.T) {
	t.Setenv("KIMEPOP_TRAFFIC_POLICY", `{"perUser":4,"perTenant":10,"perService":2,"perEndpoint":1,"maxBody":80,"timeoutMs":500,"concurrency":2,"administrative":{"shop:delete":["10.0.0.0/8"]}}`)
	s, err := parseSpec([]byte(`{"name":"shop","fields":{"name":"string!"}}`), false)
	if err != nil {
		t.Fatal(err)
	}
	def, err := compile("shop", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	mods := []core.Module{{Module: def, Authorize: func(core.Record, string, core.Record) bool { return true }, Validate: func(core.Record) error { return nil }}}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", mods)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i, code := range []int{200, 429} {
		api := assetAPI{t, core.Handler(db, mods, core.Auth{Dev: true}, nil)}
		api.call("GET", shopPath, "", nil, code)
		if i == 0 {
			api.call("DELETE", shopPath+"/item", "application/json", strings.NewReader(`{"reason":"test"}`), 403)
			api.call("POST", shopPath, "application/json", strings.NewReader(strings.Repeat("x", 81)), 413)
		}
	}
	var leaked int
	if err := db.QueryRow("SELECT count(*) FROM kp_login_budget WHERE bucket LIKE '%dev-user%'").Scan(&leaked); err != nil || leaked != 0 {
		t.Fatal("principal logged")
	}
}
func TestSignedRequests(t *testing.T) {
	t.Setenv("KIMEPOP_TRAFFIC_POLICY", `{"auditDenials":true}`)
	raw := rand.Text() + rand.Text()
	key := rand.Text() + rand.Text()
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(raw)))
	rawConfig, _ := json.Marshal(map[string]any{"worker": map[string]any{"digest": digest, "expires": time.Now().Add(time.Hour).Unix(), "permissions": []string{"shop:read"}, "signingKey": key}})
	t.Setenv("KIMEPOP_API_KEYS", string(rawConfig))
	s, err := parseSpec([]byte(`{"name":"shop","fields":{"name":"string!"}}`), false)
	if err != nil {
		t.Fatal(err)
	}
	def, err := compile("shop", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	mods := []core.Module{{Module: def, Authorize: func(core.Record, string, core.Record) bool { return true }, Validate: func(core.Record) error { return nil }}}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", mods)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	h := core.Handler(db, mods, core.Auth{Secret: []byte(rand.Text() + rand.Text())}, nil)
	call := func(method, token, nonce string, now int64, valid bool, code int) {
		t.Helper()
		r := httptest.NewRequest(method, shopPath, nil)
		r.Header.Set("Authorization", "ApiKey worker."+token)
		stamp := fmt.Sprint(now)
		mac := hmac.New(sha256.New, []byte(key))
		fmt.Fprintf(mac, "%s\n%s\n%s\n%s\n%x", stamp, nonce, method, shopPath, sha256.Sum256(nil))
		r.Header.Set("X-Signature-Timestamp", stamp)
		r.Header.Set("X-Signature-Nonce", nonce)
		if valid {
			r.Header.Set("X-Signature", fmt.Sprintf("%x", mac.Sum(nil)))
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatal(w.Code, code)
		}
	}
	now := time.Now().Unix()
	nonce := rand.Text()
	call("GET", raw, nonce, now, false, 401)
	call("GET", raw, nonce, now, true, 200)
	call("GET", raw, nonce, now, true, 401)
	call("GET", raw, rand.Text(), now-1000, true, 401)
	call("GET", "wrong", rand.Text(), now, true, 401)
	call("POST", raw, rand.Text(), now, true, 403)
	var event string
	if err := db.QueryRow(`SELECT event FROM kp_audit WHERE event->>'eventName'='AUTHORIZATION_DENIED'`).Scan(&event); err != nil || strings.Contains(event, raw) || !strings.Contains(event, "shop:create") {
		t.Fatal("missing or unsafe security event", err)
	}

}

func TestPayloadLimits(t *testing.T) {
	s, err := parseSpec([]byte(`{"name":"shop","fields":{"name":"string!"}}`), false)
	if err != nil {
		t.Fatal(err)
	}
	def, err := compile("shop", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	mods := []core.Module{{Module: def, Authorize: func(core.Record, string, core.Record) bool { return true }, Validate: func(core.Record) error { return nil }}}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", mods)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	t.Setenv("KIMEPOP_TRAFFIC_POLICY", `{"maxBody":64,"payloadLimits":{"shop:create":12,"shop:delete":100}}`)
	h := core.Handler(db, mods, core.Auth{Dev: true}, nil)
	api := assetAPI{t, h}
	api.call("POST", shopPath, "application/json", strings.NewReader(`{"name":"a"}`), 201)
	api.call("POST", shopPath, "application/json", strings.NewReader(`{"name":"ab"}`), 413)
	api.call("DELETE", shopPath+"/id", "application/json", strings.NewReader(strings.Repeat(" ", 65)), 413)
	r := httptest.NewRequest("POST", shopPath, strings.NewReader(`{"name":"b"} `))
	r.Header.Set("Content-Type", "application/json")
	r.ContentLength = -1
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 413 {
		t.Fatal("unknown length", w.Code)
	}
	for _, k := range []string{`"shop:create":0`, `"shop:create":-1`, `"shop:create":1073741825`, `"":20`} {
		func() {
			defer func() {
				if recover() == nil {
					t.Fatal("invalid limit", k)
				}
			}()
			t.Setenv("KIMEPOP_TRAFFIC_POLICY", `{"payloadLimits":{`+k+`}}`)
			core.Handler(db, mods, core.Auth{Dev: true}, nil)
		}()
	}
}
