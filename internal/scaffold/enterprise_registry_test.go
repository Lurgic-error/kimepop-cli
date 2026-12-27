package scaffold

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestEnterpriseConsumerRegistry(t *testing.T) {
	startProject(t)
	run(t, true, "add-iam")
	const file = ".kimepop/consumer-permissions.json"
	const registry = "internal/modules/roles/permissions.json"
	entries := make([]string, 12000)
	for i := range entries {
		entries[i] = fmt.Sprintf("dispatchService%d:read", i)
	}
	payload, _ := json.Marshal(entries)
	write(t, file, string(payload))
	run(t, true, "generate")
	var loaded []string
	original := read(t, registry)
	if err := json.Unmarshal([]byte(original), &loaded); err != nil || !slices.Contains(loaded, entries[11999]) {
		t.Fatal("missing catalog entries")
	}
	for _, bad := range []string{"item:*", "user:read", "auth:write", "item:read,write", "constructor:read", "ToStRiNg:read"} {
		body, _ := json.Marshal(append(entries, bad))
		write(t, file, string(body))
		run(t, false, "generate")
		if read(t, registry) != original {
			t.Fatal("invalid grant changed registry")
		}
	}
	write(t, file, "[]"+strings.Repeat(" ", 1<<20))
	run(t, false, "generate")
	if err := os.Rename(file, file+".real"); err != nil {
		t.Fatal(err)
	}
	write(t, file+".real", "[]")
	if err := os.Symlink(filepath.Base(file)+".real", file); err != nil {
		t.Fatal(err)
	}
	run(t, false, "generate")
}
