package scaffold

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestKeyAdministration(t *testing.T) {
	t.Chdir(t.TempDir())
	issue := func(id, out string) []string {
		return []string{"api-key", "issue", id, "--permissions", "shop:read", "--ttl", "2h", "--output", out}
	}
	out := run(t, true, issue("worker", "v1")...)
	client := func(dir string) string {
		t.Helper()
		var c struct{ Authorization, SigningKey string }
		if err := json.Unmarshal([]byte(read(t, dir+"/client.json")), &c); err != nil {
			t.Fatal(err)
		}
		return c.Authorization
	}
	auth := client("v1")
	if !strings.HasPrefix(auth, "ApiKey worker.") || len(auth) < 50 || strings.Contains(out, auth) || strings.Contains(read(t, "v1/registry.json"), strings.TrimPrefix(auth, "ApiKey worker.")) {
		t.Fatal("credential disclosure")
	}
	for _, path := range []string{"v1", "v1/registry.json", "v1/client.json"} {
		info, err := os.Stat(path)
		if err != nil || info.Mode().Perm()&0077 != 0 {
			t.Fatal("unsafe permissions", path)
		}
	}
	run(t, false, issue("worker", "v1")...)
	run(t, false, append(issue("worker", "clash"), "--input", "v1/registry.json")...)
	run(t, true, append(issue("second", "v2"), "--input", "v1/registry.json", "--signed")...)
	list := run(t, true, "api-key", "list", "--input", "v2/registry.json")
	var c struct{ SigningKey string }
	if json.Unmarshal([]byte(read(t, "v2/client.json")), &c) != nil || len(c.SigningKey) < 32 || !strings.Contains(list, "second") || !strings.Contains(list, "worker") || !strings.Contains(list, "shop:read") || strings.Contains(list, c.SigningKey) || strings.Contains(list, "digest") {
		t.Fatal("unsafe inventory")
	}
	run(t, true, "api-key", "revoke", "worker", "--input", "v2/registry.json", "--output", "v3")
	if _, err := os.Stat("v3/client.json"); !os.IsNotExist(err) {
		t.Fatal("revoke wrote secret")
	}
	if !strings.Contains(read(t, "v3/registry.json"), c.SigningKey) {
		t.Fatal("unrelated signing key changed")
	}
	s, err := parseSpec([]byte(`{"name":"shop","fields":{"name":"string!"}}`), false)
	if err != nil {
		t.Fatal(err)
	}
	def, err := compile("shop", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	mods := []core.Module{{Module: def, Authorize: func(core.Record, string, core.Record) bool { return true }}}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", mods)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, step := range []struct {
		dir  string
		code int
	}{{"v1", 200}, {"v2", 200}, {"v3", 401}} {
		t.Setenv("KIMEPOP_API_KEYS", read(t, step.dir+"/registry.json"))
		h := core.Handler(db, mods, core.Auth{Secret: []byte(rand.Text() + rand.Text())}, nil)
		r := httptest.NewRequest("GET", shopPath, nil)
		r.Header.Set("Authorization", auth)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != step.code {
			t.Fatalf("%s got %d", step.dir, w.Code)
		}
	}
	for _, bad := range [][]string{{"--ttl", "0s"}, {"--ttl", "8761h"}, {"--permissions", "*"}, {"--permissions", "user:*"}, {"--permissions", "shop:read,shop:read"}, {"--input", "missing"}} {
		run(t, false, append(issue("third", "invalid"), bad...)...)
		if _, err := os.Stat("invalid"); !os.IsNotExist(err) {
			t.Fatal("wrote invalid configuration")
		}
	}
	run(t, false, issue("../escape", "bad")...)
	run(t, false, "api-key", "revoke", "unknown", "--input", "v1/registry.json", "--output", "bad")
	if err := os.Chmod("v2/registry.json", 0644); err != nil {
		t.Fatal(err)
	}
	run(t, false, "api-key", "list", "--input", "v2/registry.json")
	if err := os.Symlink("v1/registry.json", "link"); err != nil {
		t.Fatal(err)
	}
	run(t, false, "api-key", "list", "--input", "link")
	results := make(chan error, 2)
	for range 2 {
		go func() { results <- Run(issue("racer", "shared"), &bytes.Buffer{}) }()
	}
	first, second := <-results, <-results
	if (first == nil) == (second == nil) {
		t.Fatal("expected one publisher")
	}
}
