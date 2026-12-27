package scaffold

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func iamModules(t *testing.T) []core.Module {
	startProject(t)
	run(t, true, "add-iam")
	p := project{root: ".", modules: map[string]schema.Module{}, specs: map[string]schema.Spec{}}
	if err := p.load(); err != nil {
		t.Fatal(err)
	}
	if err := p.resolve(); err != nil {
		t.Fatal(err)
	}
	var ms []core.Module
	for _, m := range p.modules {
		ms = append(ms, core.Module{Module: m, Authorize: func(object, string, object) bool { return true }, Validate: func(object) error { return nil }})
	}
	return ms
}

func TestNodeAuthHTTP(t *testing.T) {
	ms := iamModules(t)
	file := filepath.Join(t.TempDir(), "iam.db")
	db, err := store.Open(t.Context(), "sqlite", file, ms)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db2, err := store.Open(t.Context(), "sqlite", file, ms)
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	auth := core.Auth{Secret: []byte(rand.Text() + rand.Text())}
	first, second := core.Handler(db, ms, auth, nil), core.Handler(db2, ms, auth, nil)
	token := ""
	call := func(h http.Handler, op string, body object, want int, message, field string) object {
		t.Helper()
		method := "POST"
		if op == "me" {
			method = "GET"
		}
		payload, _ := json.Marshal(body)
		r := httptest.NewRequest(method, "/api/v1/auth/"+op, strings.NewReader(string(payload)))
		r.Header.Set("User-Agent", "contract")
		r.Header.Set("X-Correlation-ID", "trace")
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		var res object
		if w.Code != want || json.Unmarshal(w.Body.Bytes(), &res) != nil {
			t.Errorf("%s got %d want %d", op, w.Code, want)
			return nil
		}
		if w.Header().Get("Cache-Control") != "no-store" || res["success"] != (want == 200) || message != "" && res["message"] != message {
			t.Errorf("bad %s envelope: %v", op, res["message"])
		}
		if want == 429 && w.Header().Get("Retry-After") == "" {
			t.Error("missing retry delay")
		}
		if field != "" {
			details := res["error"].(object)["details"].([]any)
			if len(details) != 1 || details[0] != field {
				t.Errorf("bad %s details, want %s", op, field)
			}
		}
		for _, s := range []string{"passwordHash", "refreshTokenHash", "credentialRevision", "clearedCookie"} {
			if strings.Contains(w.Body.String(), s) {
				t.Errorf("%s exposed %s", op, s)
			}
		}
		data, _ := res["data"].(object)
		return data
	}
	email := "admin@example.org"
	password := rand.Text()
	if err := core.SeedIAM(t.Context(), db, ms, []byte(defaultSeed), email, password); err != nil {
		t.Fatal(err)
	}
	if err := core.SeedIAM(t.Context(), db, ms, []byte(defaultSeed), email, password); err == nil {
		t.Error("re-seed accepted")
	}
	for _, op := range []string{"me", "logout", "change-password"} {
		call(first, op, nil, 401, "", "")
	}
	call(first, "refresh", object{}, 400, "A refresh token is required.", "refreshToken")
	call(first, "login", object{}, 400, "Email is required.", "email")
	for i := range 10 {
		h := first
		if i%2 == 1 {
			h = second
		}
		if i == 5 {
			call(h, "login", object{"email": email, "password": password}, 200, "Signed in successfully.", "")
		}
		call(h, "login", object{"email": email, "password": "short"}, 400, "Password must be at least 12 characters.", "password")
	}
	call(second, "login", object{"email": " ADMIN@EXAMPLE.ORG ", "password": password}, 429, "Too many sign-in attempts. Please try again later.", "")
	// Use a distinct network for the successful flow.
	routed := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { r.RemoteAddr = "192.0.2.33:443"; first.ServeHTTP(w, r) })
	data := call(routed, "login", object{"email": email, "password": password}, 200, "Signed in successfully.", "")
	token = data["accessToken"].(string)
	me := call(second, "me", nil, 200, "Current session retrieved successfully.", "")
	if me["user"].(object)["email"] != email || me["permissions"].([]any)[0] != "*" {
		t.Fatal("actor or grants lost")
	}
	fresh := call(second, "refresh", object{"refreshToken": data["refreshToken"]}, 200, "Session refreshed successfully.", "")
	token = fresh["accessToken"].(string)
	call(first, "change-password", object{}, 400, "Your current password is required.", "currentPassword")
	call(first, "change-password", object{"currentPassword": password, "newPassword": password}, 400, "The new password must differ from the current one.", "newPassword")
	call(first, "change-password", object{"currentPassword": password, "newPassword": "short"}, 400, "Password must be at least 12 characters.", "password")
	call(first, "change-password", object{"currentPassword": rand.Text(), "newPassword": rand.Text()}, 401, "Your current password is incorrect.", "")
	next := rand.Text()
	changed := call(first, "change-password", object{"currentPassword": password, "newPassword": next}, 200, "Password changed successfully. Every other session has been signed out — please sign in again there. Your current access token cannot be revoked and stays valid for up to 15 more minutes regardless — if your account may be compromised, treat it as live until then.", "")
	if len(changed) != 2 || changed["sessionsRevoked"] != true || changed["changed"] != true {
		t.Error("wrong password result")
	}
	call(second, "refresh", object{"refreshToken": fresh["refreshToken"]}, 401, "", "")
	call(second, "logout", object{}, 200, "Signed out successfully.", "")
	fallback := core.Handler(cleanupUnavailable{db}, ms, auth, nil)
	signed := call(fallback, "login", object{"email": email, "password": next}, 200, "Signed in successfully.", "")
	token = signed["accessToken"].(string)
	result := call(fallback, "change-password", object{"currentPassword": next, "newPassword": rand.Text()}, 200, "Password changed successfully, but signing out your other sessions failed — please revoke them manually or contact an administrator. Your current access token also stays valid for up to 15 more minutes regardless.", "")
	if len(result) != 2 || result["changed"] != true || result["sessionsRevoked"] != false {
		t.Error("incomplete partial success")
	}
	var n int
	if err := db.QueryRow("SELECT count(*) FROM kp_audit WHERE event ->> 'correlationId'='trace' AND event ->> 'eventName'='IAM_USER_PASSWORD_CHANGED'").Scan(&n); err != nil || n != 2 {
		t.Error(n, err)
	}
}

// Exercise a fallback in-memory login limiter and a real failed cleanup
// transaction without changing how password mutations are committed.
type cleanupUnavailable struct{ core.Repository }
type cleanupTx struct{ core.Tx }

func (r cleanupUnavailable) Transaction(ctx context.Context, fn func(core.Tx) error) error {
	return r.Repository.Transaction(ctx, func(tx core.Tx) error { return fn(cleanupTx{tx}) })
}
func (tx cleanupTx) Visit(key string, q core.Query, yield func(object) bool) error {
	if key == "sessions" {
		return errors.New("cleanup unavailable")
	}
	return tx.Tx.Visit(key, q, yield)
}
