package scaffold

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestReleaseCommands(t *testing.T) {
	startProject(t)
	dir := t.TempDir()
	runner := filepath.Join(dir, "runner")
	result := filepath.Join(dir, "result")
	code := fmt.Sprintf("#!/bin/sh\nset -eu\ntest -z \"${DATABASE_URL:-}\"\nprintf '%%s %%s %%s %%s' \"$1\" \"$2\" \"$3\" \"$4\" > %q\n/bin/cat >> %q\n", result, result)
	write(t, runner, code)
	if err := os.Chmod(runner, 0700); err != nil {
		t.Fatal(err)
	}
	pub, key, _ := ed25519.GenerateKey(nil)
	t.Setenv("KIMEPOP_RELEASE_KEY", base64.StdEncoding.EncodeToString(pub))
	t.Setenv("KIMEPOP_RELEASE_RUNNER", runner)
	t.Setenv("DATABASE_URL", "synthetic-must-not-be-inherited")
	write(t, "api.zip", "bundle")
	hash := func(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
	sign := func(op string, expires time.Time) {
		raw, _ := json.Marshal(object{"id": "review123", "project": "inventory", "action": op, "environment": "test", "artifact": hash("bundle"), "runner": hash(code), "commit": strings.Repeat("a", 40), "expires": expires.UTC().Format(time.RFC3339)})
		write(t, "approval.json", string(pretty(object{"approval": raw, "signature": ed25519.Sign(key, append([]byte("kimepop-release-v1\x00"), raw...))})))
	}
	sign("deploy", time.Now().Add(-time.Minute))
	run(t, false, "deploy", "api.zip", "approval.json")
	sign("deploy", time.Now().Add(time.Hour))
	run(t, true, "deploy", "api.zip", "approval.json", "--dry-run")
	run(t, false, "rollback", "api.zip", "approval.json")
	write(t, "api.zip", "tamper")
	run(t, false, "deploy", "api.zip", "approval.json")
	write(t, "api.zip", "bundle")
	if _, err := os.Stat(result); !os.IsNotExist(err) {
		t.Fatal("unexpected delivery")
	}
	run(t, true, "deploy", "api.zip", "approval.json")
	mustContain(t, read(t, result), "deploy inventory test review123bundle")
	sign("rollback", time.Now().Add(time.Hour))
	run(t, true, "rollback", "api.zip", "approval.json")
	mustContain(t, read(t, result), "rollback inventory test review123bundle")
	write(t, runner, code+"\n")
	run(t, false, "rollback", "api.zip", "approval.json")
	t.Setenv("KIMEPOP_RELEASE_KEY", "")
	run(t, false, "rollback", "api.zip", "approval.json")
}
