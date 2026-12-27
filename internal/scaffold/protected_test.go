package scaffold

import (
	"crypto/rand"
	"encoding/base64"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestProtectedFields(t *testing.T) {
	startProject(t)
	run(t, true, "m", "profile", "-f", "name:string!,pin:secret!,note:encrypted!")
	run(t, true, "doctor")
	raw := read(t, "internal/modules/profile/profile.spec.json")
	s, err := parseSpec([]byte(raw), false)
	if err != nil {
		t.Fatal(err)
	}
	compiled, err := compile("profile", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := core.Module{Module: compiled, Authorize: func(core.Record, string, core.Record) bool { return true }, Validate: func(core.Record) error { return nil }}
	mods := []core.Module{m}
	t.Setenv("KIMEPOP_FIELD_KEY", "")
	if db, err := store.Open(t.Context(), "sqlite", ":memory:", mods); err == nil {
		db.Close()
		t.Fatal("missing encryption key allowed")
	}
	key := make([]byte, 32)
	rand.Read(key)
	t.Setenv("KIMEPOP_FIELD_KEY", base64.StdEncoding.EncodeToString(key))
	db, err := store.Open(t.Context(), "sqlite", ":memory:", mods, store.WithOutbox)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, mods, core.Auth{Dev: true}, nil)}
	path := "/api/v1/profiles"
	api.json("POST", path, `{"name":"example","pin":"short","note":"sample note"}`, 400)
	pin := rand.Text()
	row := api.json("POST", path, `{"name":"example","pin":"`+pin+`","note":"sample note"}`, 201)
	if row["pin"] != nil || row["note"] != nil {
		t.Fatal("response leaked protected data")
	}
	id := row["profileId"].(string)
	api.json("PATCH", path+"/"+id, `{"name":"other"}`, 200)
	if err = db.Transaction(t.Context(), func(tx core.Tx) error {
		r, err := tx.Get(m.Key, id)
		if err != nil {
			return err
		}
		hash, _ := r["pin"].(string)
		if !identity.Verify(pin, hash) || r["note"] != "sample note" {
			t.Fatal("hash or decrypted value unavailable")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, query := range []string{"SELECT data FROM kp_records", "SELECT event FROM kp_audit", "SELECT body FROM kp_outbox"} {
		var raw string
		if db.QueryRow(query).Scan(&raw) != nil || strings.Contains(raw, pin) || strings.Contains(raw, "sample note") {
			t.Fatal("stored sensitive data exposed")
		}
		if query != "SELECT data FROM kp_records" && strings.Contains(raw, "scrypt$") {
			t.Fatal("hash leak")
		}
	}
	api.call("GET", path+"?sort=note", "", nil, 400)
	api.call("GET", path+"?pin=test", "", nil, 400)
	if _, err := db.Exec("UPDATE kp_records SET data=json_set(data,'$.note','corrupt')"); err != nil {
		t.Fatal(err)
	}
	api.call("GET", path+"/"+id, "", nil, 500)
	api.call("GET", path, "", nil, 500)
	run(t, false, "m", "bad", "-f", "name:string!,note:encrypted", "--export", "note")
}
