package scaffold

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAccountSessionsHTTP(t *testing.T) {
	ms := iamModules(t)
	cfg, _ := json.Marshal(map[string]any{"sessionLimit": 3, "idleMinutes": 5, "mfaKey": []byte(rand.Text()[:16] + rand.Text()[:16])})
	t.Setenv("KIMEPOP_ACCOUNT_POLICY", string(cfg))
	db, err := store.Open(t.Context(), "sqlite", ":memory:", ms)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	auth := core.Auth{Secret: []byte(rand.Text() + rand.Text())}
	h := core.Handler(db, ms, auth, nil)
	email, password := "user@example.org", rand.Text()
	if err = core.SeedIAM(t.Context(), db, ms, []byte(defaultSeed), email, password); err != nil {
		t.Fatal(err)
	}
	token := ""
	call := func(method, op string, body object, code int) object {
		t.Helper()
		payload, _ := json.Marshal(body)
		r := httptest.NewRequest(method, "/api/v1/auth/"+op, strings.NewReader(string(payload)))
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != code || strings.Contains(w.Body.String(), "_kp_") {
			t.Fatal(op, w.Code, code)
		}
		var result struct{ Data object }
		if json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatal("invalid response")
		}
		return result.Data
	}
	credentials := object{"email": email, "password": password}
	token = call("POST", "login", credentials, 200)["accessToken"].(string)
	sessions := call("GET", "sessions", nil, 200)["sessions"].([]any)
	call("POST", "end-session", object{"sessionId": sessions[0].(object)["sessionId"]}, 200)
	call("GET", "me", nil, 401)
	token = call("POST", "login", credentials, 200)["accessToken"].(string)
	call("POST", "totp-start", object{"password": "different"}, 401)
	enrollment := call("POST", "totp-start", object{"password": password}, 200)
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(enrollment["secret"].(string))
	if err != nil {
		t.Fatal(err)
	}
	var counter [8]byte
	binary.BigEndian.PutUint64(counter[:], uint64(time.Now().Unix()/30))
	mac := hmac.New(sha1.New, key)
	mac.Write(counter[:])
	sum := mac.Sum(nil)
	code := fmt.Sprintf("%06d", (binary.BigEndian.Uint32(sum[sum[len(sum)-1]&15:])&0x7fffffff)%1000000)
	reply := call("POST", "totp-confirm", object{"code": code}, 200)
	recovery := reply["recoveryCodes"].([]any)[0].(string)
	call("GET", "me", nil, 401)
	token = ""
	call("POST", "login", credentials, 401)
	credentials["code"] = code
	call("POST", "login", credentials, 401)
	credentials["code"] = recovery
	token = call("POST", "login", credentials, 200)["accessToken"].(string)
	call("POST", "login", credentials, 401)
	call("GET", "login-history", nil, 200)
	call("POST", "logout-all", nil, 200)
	call("GET", "me", nil, 401)
	var raw string
	if err = db.QueryRow("select data from kp_records where module='users'").Scan(&raw); err != nil || strings.Contains(raw, recovery) || strings.Contains(raw, enrollment["secret"].(string)) {
		t.Fatal("factor disclosure")
	}
}

func TestManagedSuspension(t *testing.T) {
	ms := iamModules(t)
	db, err := store.Open(t.Context(), "sqlite", ":memory:", ms)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	email, pass := "ops@example.org", rand.Text()
	if err = core.SeedIAM(t.Context(), db, ms, []byte(defaultSeed), email, pass); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KIMEPOP_ACCOUNT_POLICY", `{"idleMinutes":15}`)
	h := core.Handler(db, ms, core.Auth{Secret: []byte(rand.Text() + rand.Text())}, nil)
	call := func(method, path, token string, body object, want int) object {
		t.Helper()
		raw, _ := json.Marshal(body)
		r := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(string(raw)))
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatal(path, w.Code, want)
		}
		var out struct{ Data object }
		if json.Unmarshal(w.Body.Bytes(), &out) != nil {
			t.Fatal("invalid response")
		}
		return out.Data
	}
	login := func(email string) string {
		return call("POST", "auth/login", "", object{"email": email, "password": pass}, 200)["accessToken"].(string)
	}
	admin := login(email)
	member := "member@example.org"
	id := call("POST", "users", admin, object{"fullName": "Member", "email": member, "password": pass}, 201)["userId"].(string)
	issued := login(member)
	status := "users/" + id + "/status"
	call("PATCH", status, issued, object{"status": "suspended"}, 403)
	call("PATCH", status, admin, object{"status": "suspended", "reason": "review"}, 200)
	call("GET", "auth/me", issued, nil, 401)
	call("PATCH", status, admin, object{"status": "active", "reason": "review completed"}, 200)
	call("GET", "auth/me", issued, nil, 401)
	call("GET", "auth/me", login(member), nil, 200)
}
