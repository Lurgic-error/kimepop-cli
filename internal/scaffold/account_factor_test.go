package scaffold

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestAccountFactorReplacementHTTP(t *testing.T) {
	ms := iamModules(t)
	cfg, _ := json.Marshal(object{"sessionLimit": 4, "mfaKey": []byte(rand.Text()[:16] + rand.Text()[:16])})
	t.Setenv("KIMEPOP_ACCOUNT_POLICY", string(cfg))
	db, err := store.Open(t.Context(), "sqlite", ":memory:", ms)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	h := core.Handler(db, ms, core.Auth{Secret: []byte(rand.Text() + rand.Text())}, nil)
	email, password := "factor@example.test", rand.Text()
	if err = core.SeedIAM(t.Context(), db, ms, []byte(defaultSeed), email, password); err != nil {
		t.Fatal(err)
	}
	call := func(token, op string, body object, status int) object {
		t.Helper()
		method := http.MethodPost
		if body == nil {
			method = http.MethodGet
		}
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(method, "/api/v1/auth/"+op, strings.NewReader(string(raw)))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		response := httptest.NewRecorder()
		h.ServeHTTP(response, req)
		if response.Code != status || strings.Contains(response.Body.String(), "_kp_") {
			t.Fatalf("%s returned %d instead of %d or exposed a protected field", op, response.Code, status)
		}
		var parsed struct{ Data object }
		if json.Unmarshal(response.Body.Bytes(), &parsed) != nil {
			t.Fatal("invalid response")
		}
		return parsed.Data
	}
	otp := func(key string) string {
		raw, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(key)
		if err != nil {
			t.Fatal("invalid key")
		}
		var counter [8]byte
		binary.BigEndian.PutUint64(counter[:], uint64(time.Now().Unix()/30))
		mac := hmac.New(sha1.New, raw)
		mac.Write(counter[:])
		sum := mac.Sum(nil)
		return fmt.Sprintf("%06d", (binary.BigEndian.Uint32(sum[sum[len(sum)-1]&15:])&0x7fffffff)%1000000)
	}
	login := func(code string, status int) string {
		t.Helper()
		value := call("", "login", object{"email": email, "password": password, "code": code}, status)
		token, _ := value["accessToken"].(string)
		return token
	}
	call("", "security", nil, http.StatusUnauthorized)
	initial := login("", http.StatusOK)
	profile := call(initial, "security", nil, http.StatusOK)
	if len(profile) != 4 || profile["authenticatorEnabled"] != false || profile["codesRemaining"] != float64(0) {
		t.Fatal("bad initial status")
	}
	call(initial, "totp-replace", object{"password": password, "code": "invalid"}, http.StatusForbidden)
	secret := call(initial, "totp-start", object{"password": password}, http.StatusOK)["secret"].(string)
	codes := call(initial, "totp-confirm", object{"code": otp(secret)}, http.StatusOK)["recoveryCodes"].([]any)
	call(initial, "security", nil, http.StatusUnauthorized)
	current := login(codes[0].(string), http.StatusOK)
	call(current, "totp-start", object{"password": password}, http.StatusForbidden)
	call(current, "totp-replace", object{"password": password, "code": "incorrect"}, http.StatusUnauthorized)
	call(current, "totp-replace", object{"password": "incorrect", "code": codes[1]}, http.StatusUnauthorized)
	setup := call(current, "totp-replace", object{"password": password, "code": codes[1]}, http.StatusOK)["secret"].(string)
	login(codes[1].(string), http.StatusUnauthorized)
	if setup == secret {
		t.Fatal("factor reused")
	}
	profile = call(current, "security", nil, http.StatusOK)
	if len(profile) != 4 || profile["authenticatorEnabled"] != true || profile["codesRemaining"] != float64(8) {
		t.Fatal("bad setup status")
	}
	previous := call(current, "sessions", nil, http.StatusOK)["sessions"].([]any)[0].(object)["sessionId"]
	other := login(codes[2].(string), http.StatusOK)
	call(other, "totp-confirm", object{"code": otp(setup)}, http.StatusUnauthorized)
	call(current, "totp-confirm", object{"code": otp(setup), "expectedSessions": []any{previous}}, http.StatusConflict)
	call(current, "totp-confirm", object{"code": otp(setup), "expectedCodes": 8}, http.StatusConflict)
	ids := []string{}
	for _, row := range call(current, "sessions", nil, http.StatusOK)["sessions"].([]any) {
		ids = append(ids, row.(object)["sessionId"].(string))
	}
	confirmation := object{"code": otp(setup), "expectedCodes": 7, "expectedSessions": ids}
	replacement := call(current, "totp-confirm", confirmation, http.StatusOK)["recoveryCodes"].([]any)
	if len(replacement) != 10 {
		t.Fatal("missing replacement codes")
	}
	call(other, "security", nil, http.StatusUnauthorized)
	call(current, "totp-confirm", confirmation, http.StatusUnauthorized)
	login(codes[3].(string), http.StatusUnauthorized)
	latest := login(replacement[0].(string), http.StatusOK)
	call(latest, "totp-confirm", confirmation, http.StatusConflict)
	call(latest, "totp-confirm", object{"code": otp(setup)}, http.StatusUnauthorized)
	if call(latest, "security", nil, http.StatusOK)["codesRemaining"] != float64(9) {
		t.Fatal("replacement code balance wrong")
	}
	var raw string
	if err = db.QueryRow("select data from kp_records where module='users'").Scan(&raw); err != nil || strings.Contains(raw, setup) || strings.Contains(raw, replacement[1].(string)) || strings.Contains(raw, "_kp_pending") {
		t.Fatal("factor state disclosure")
	}
}
