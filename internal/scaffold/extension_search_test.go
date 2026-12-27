package scaffold

import (
	"crypto/ed25519"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestExtensionSearch(t *testing.T) {
	t.Chdir(t.TempDir())
	if err := os.Mkdir("catalog", 0700); err != nil {
		t.Fatal(err)
	}
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	trusted, _ := json.Marshal(map[string][]byte{"publisher": public, "other": public})
	t.Setenv("KIMEPOP_EXTENSION_KEYS", string(trusted))
	writeBundle := func(file, name, version, publisher string, tamper bool) {
		raw, err := json.Marshal(object{"name": name, "version": version, "minimum": "v0.4.0", "maximum": "v1.0.0", "description": "Verified field pack", "fragment": object{"fields": object{"notes": "string"}}})
		if err != nil {
			t.Fatal(err)
		}
		packet := extensionBundle{publisher, raw, ed25519.Sign(private, append([]byte("kimepop-extension-v1\x00"), raw...))}
		if tamper {
			packet.Signature[0] ^= 1
		}
		encoded, err := json.Marshal(packet)
		if err != nil {
			t.Fatal(err)
		}
		write(t, "catalog/"+file, string(encoded))
	}
	search := func(ok bool, terms ...string) string {
		t.Helper()
		return run(t, ok, append([]string{"extension", "search", "catalog"}, terms...)...)
	}
	write(t, "catalog/README.md", "local catalogue")
	writeBundle("v1.json", "billing", "v1.2.0", "publisher", false)
	writeBundle("v2.json", "billing", "v1.10.0", "publisher", false)
	writeBundle("extra.json", "address", "v1.0.0", "publisher", false)
	var entries []map[string]string
	result := search(true)
	if json.Unmarshal([]byte(result), &entries) != nil || len(entries) != 3 || entries[0]["name"] != "address" || entries[1]["version"] != "v1.10.0" || entries[2]["file"] != "v1.json" || entries[1]["publisher"] != "publisher" || entries[0]["description"] != "Verified field pack" || len(entries[0]) != 5 {
		t.Fatal("unexpected extension results")
	}
	if strings.Contains(search(true, "BILL"), "address") || strings.TrimSpace(search(true, "absent")) != "[]" || search(true, "FIELD") != result {
		t.Fatal("wrong search scope")
	}
	if _, err := os.Stat(".kimepop"); !os.IsNotExist(err) {
		t.Fatal("search created project state")
	}
	for _, invalid := range []struct {
		version, publisher string
		tamper             bool
	}{{"v1.2.0", "publisher", false}, {"v2.0.0", "other", false}, {"v2.0.0", "publisher", true}} {
		writeBundle("z.json", "billing", invalid.version, invalid.publisher, invalid.tamper)
		if search(false, "address") != "" {
			t.Fatal("printed partial catalogue")
		}
	}
	if err := os.Remove("catalog/z.json"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("v1.json", "catalog/link.json"); err != nil {
		t.Fatal(err)
	}
	search(false)
	run(t, false, "extension", "search")
}
