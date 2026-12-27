package scaffold

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"github.com/go-webauthn/webauthn/protocol/webauthncbor"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPasskeyLifecycle(t *testing.T) {
	ms := iamModules(t)
	cfg, _ := json.Marshal(map[string]any{"passkeyOrigin": "https://login.example.org"})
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
	call("POST", "passkey-enroll", object{"currentPassword": "invalid"}, 401)
	options := call("POST", "passkey-enroll", object{"currentPassword": password}, 200)["publicKey"].(object)
	handle := options["user"].(object)["id"]
	encode := base64.RawURLEncoding.EncodeToString
	id := []byte(rand.Text())
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	rp := sha256.Sum256([]byte("login.example.org"))
	client := func(kind string, challenge any, origin string) []byte {
		data, _ := json.Marshal(object{"type": kind, "challenge": challenge, "origin": origin})
		return data
	}
	cbor := func(v any) []byte {
		b, e := webauthncbor.Marshal(v)
		if e != nil {
			t.Fatal(e)
		}
		return b
	}
	data := append(rp[:], 0x45, 0, 0, 0, 0)
	data = append(data, make([]byte, 16)...)
	data = binary.BigEndian.AppendUint16(data, uint16(len(id)))
	data = append(data, id...)
	data = append(data, cbor(map[int]any{1: 1, 3: -8, -1: 6, -2: []byte(pub)})...)
	response := object{"type": "public-key", "id": encode(id), "rawId": encode(id), "response": object{
		"clientDataJSON":    encode(client("webauthn.create", options["challenge"], "https://login.example.org")),
		"attestationObject": encode(cbor(object{"fmt": "none", "attStmt": object{}, "authData": data})),
	}}
	call("POST", "passkey-confirm", object{"credential": response}, 200)
	call("POST", "passkey-confirm", object{"credential": response}, 401)
	token = ""
	start := func() any {
		return call("POST", "passkey-start", object{"email": email}, 200)["publicKey"].(object)["challenge"]
	}
	assertion := func(challenge any, origin string, flags byte) object {
		body := client("webauthn.get", challenge, origin)
		hash := sha256.Sum256(body)
		authData := append(rp[:], flags, 0, 0, 0, 1)
		signature := ed25519.Sign(priv, append(authData, hash[:]...))
		return object{"email": email, "credential": object{"type": "public-key", "id": encode(id), "rawId": encode(id), "response": object{
			"clientDataJSON": encode(body), "authenticatorData": encode(authData), "signature": encode(signature), "userHandle": handle,
		}}}
	}
	expired := assertion(start(), "https://login.example.org", 5)
	if _, err := db.ExecContext(t.Context(), `UPDATE kp_records SET data=json_set(data,'$._kp_pkUntil','2000-01-01T00:00:00Z') WHERE module='users'`); err != nil {
		t.Fatal(err)
	}
	call("POST", "passkey-login", expired, 401)
	challenge := start()
	call("POST", "passkey-login", assertion(challenge, "https://another.example.org", 5), 401)
	call("POST", "passkey-login", assertion(start(), "https://login.example.org", 1), 401)
	old := assertion(start(), "https://login.example.org", 5)
	valid := assertion(start(), "https://login.example.org", 5)
	call("POST", "passkey-login", old, 401)
	token = call("POST", "passkey-login", valid, 200)["accessToken"].(string)
	call("GET", "me", nil, 200)
	call("POST", "passkey-login", valid, 401)
	call("POST", "passkey-remove", object{"currentPassword": password}, 200)
	call("GET", "me", nil, 401)
	call("POST", "passkey-login", assertion(start(), "https://login.example.org", 5), 401)
}
