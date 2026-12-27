package scaffold

import (
	"encoding/json"
	"io"
	"os"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestDocumentReplayDocumentation(t *testing.T) {
	s, err := parseSpec([]byte(`{"name":"claim","idempotencySeconds":120,"fields":{"name":"string!"}}`), false)
	if err != nil {
		t.Fatal(err)
	}
	m, err := compile("claim", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	raw, md := (project{modules: map[string]schema.Module{"claim": m}}).docs()
	var spec struct {
		Paths map[string]map[string]struct {
			Seconds    int `json:"x-replay-seconds"`
			Parameters []struct{ Name, In string }
			Responses  map[string]any
		}
	}
	if err := json.Unmarshal(raw, &spec); err != nil {
		t.Fatal(err)
	}
	for _, r := range m.Routes {
		op := spec.Paths[r.Path][strings.ToLower(r.Method)]
		expect := !r.Bulk && (r.Action == "create" || r.Action == "update")
		header := false
		for _, param := range op.Parameters {
			if param.In == "header" && param.Name == "Idempotency-Key" {
				header = true
			}
		}
		if header != expect || expect && (op.Seconds != 120 || op.Responses["409"] == nil) || !expect && op.Seconds != 0 {
			t.Errorf("incorrect replay documentation for %s %s", r.Method, r.Path)
		}
	}
	if !strings.Contains(string(md), "Replay for 120 seconds") {
		t.Fatal("missing Markdown replay window")
	}
}

const newReplayAction = `{"customActions":{"rename":{"method":"PATCH","path":"rename","event":"RENAMED","permission":"claim:rename","replaySeconds":300,"input":{"label":{"type":"string","required":true}},"set":{"name":"input.label"}}}}`

func TestDocumentReplayProjects(t *testing.T) {
	for _, engine := range []string{"mysql", "mongodb"} {
		t.Run(engine, func(t *testing.T) {
			t.Chdir(t.TempDir())
			t.Setenv("DATABASE_URL", "")
			t.Setenv("DB_DRIVER", "")
			run(t, true, "new", "register", "--db", engine)
			t.Chdir("register")
			for _, invalid := range []string{"0", "-1", "null", "2592001", "1.5", `"5"`, `true`} {
				run(t, false, "m", "claim", "-f", "name:string!", "--module-options", `{"idempotencySeconds":`+invalid+`}`)
			}
			run(t, true, "m", "claim", "-f", "name:string!", "--module-options", `{"idempotencySeconds":300}`)
			run(t, true, "m", "entry", "-f", "name:string!", "--module-options", newReplayAction)
			for path, want := range map[string]string{
				"internal/modules/claim/claim.spec.json": "idempotencySeconds",
				"internal/modules/entry/entry.spec.json": "replaySeconds",
				"internal/documentdb/receipts.go":        "func (t numberTransaction) Claim(",
			} {
				if !strings.Contains(read(t, path), want) {
					t.Fatalf("missing replay setting in %s", path)
				}
			}
			for _, cmd := range []string{"receipts", "prune-receipts"} {
				run(t, true, "migrate", cmd, "--dry-run")
			}
			run(t, true, "migrate", "create", "baseline")
			for _, cmd := range []string{"receipts", "prune-receipts"} {
				run(t, true, "migrate", cmd, "--dry-run")
			}
			run(t, true, "doctor")
		})
	}
}

func TestDocumentReplayUpgrade(t *testing.T) {
	for _, driver := range []string{"mysql", "mongodb"} {
		t.Run(driver, func(t *testing.T) {
			t.Chdir(t.TempDir())
			run(t, true, "new", "registry", "--db", driver)
			t.Chdir("registry")
			run(t, true, "m", "claim", "-f", "name:string!,privateNote:encrypted")
			const hook = "internal/modules/claim/hooks.go"
			authored := read(t, hook) + "\n// Local validation rules.\n"
			write(t, hook, authored)
			const adapter = "internal/documentdb/receipts.go"
			if err := os.Remove(adapter); err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
			// The previous adapter had the same encrypted-field path and no replay support.
			const opener = "internal/documentdb/managed.go"
			write(t, opener, strings.Replace(read(t, opener), "(m.IdempotencySeconds != 0 || m.UsesCommandReceipts()) && (!extended || m.IAM)", "m.IdempotencySeconds != 0 || m.UsesCommandReceipts()", 1))
			run(t, true, "generate", "claim")
			reject := func() {
				t.Helper()
				for _, settings := range []string{`{"idempotencySeconds":300}`, newReplayAction} {
					err := Run([]string{"m", "entry", "-f", "name:string!", "--module-options", settings}, io.Discard)
					if err == nil || !strings.Contains(err.Error(), "kimepop-go upgrade") {
						t.Fatalf("missing stale replay refusal with guidance: %v", err)
					}
					if _, err := os.Stat("internal/modules/entry"); !os.IsNotExist(err) || read(t, hook) != authored {
						t.Fatal("changed files during refusal")
					}
				}
			}
			reject()
			write(t, adapter, "// func (t numberTransaction) Claim(\npackage adapters\n")
			reject()
			if err := os.Remove(adapter); err != nil {
				t.Fatal(err)
			}
			run(t, true, "upgrade", "--allow-dirty", "--dry-run")
			if _, err := os.Stat(adapter); !os.IsNotExist(err) {
				t.Fatal("preview wrote the adapter")
			}
			run(t, true, "upgrade", "--allow-dirty")
			run(t, true, "m", "entry", "-f", "name:string!", "--module-options", newReplayAction)
			run(t, true, "generate", "entry")
			run(t, true, "doctor")
			if read(t, hook) != authored {
				t.Fatal("upgrade overwrote authored validation")
			}
		})
	}
}
