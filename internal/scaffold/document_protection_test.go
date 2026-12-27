package scaffold

import (
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDocumentProtectionProjects(t *testing.T) {
	for _, engine := range []string{"mysql", "mongodb"} {
		t.Run(engine, func(t *testing.T) {
			t.Chdir(t.TempDir())
			for _, name := range []string{"DATABASE_URL", "DB_DRIVER", "KIMEPOP_FIELD_KEY", "KIMEPOP_FIELD_KEYS"} {
				t.Setenv(name, "")
			}
			run(t, true, "new", "inbox", "--db", engine)
			t.Chdir("inbox")
			run(t, true, "m", "profile", "-f", "title:string!,privateNote:encrypted!")
			run(t, true, "migrate", "create", "baseline")
			run(t, true, "migrate", "apply", "--dry-run")
			// A missing key must be caught before any attempt to set up the database.
			if err := Run([]string{"migrate", "apply"}, io.Discard); err == nil || !strings.Contains(err.Error(), "KIMEPOP_FIELD_KEY") {
				t.Error("missing key was not checked before database setup")
			}
			opener := "internal/documentdb/managed.go"
			if engine == "mongodb" {
				opener = "internal/documentdb/mongo_managed.go"
			}
			if !strings.Contains(read(t, opener), "store.ProtectDocuments") || !strings.Contains(read(t, "internal/documentdb/adapters.go"), "t.protection.Encode(") {
				t.Fatal("generated adapter missing protection")
			}
			hook := "internal/modules/profile/hooks.go"
			authored := read(t, hook) + "\n// Retain project validation.\n"
			write(t, hook, authored)
			const wrapper = "internal/store/document_protection.go"
			// Older generated projects have no wrapper. Review cannot write it.
			if err := os.Remove(wrapper); err != nil {
				t.Fatal(err)
			}
			run(t, true, "upgrade", "--allow-dirty", "--dry-run")
			if _, err := os.Stat(wrapper); !os.IsNotExist(err) {
				t.Fatal("preview wrote the field wrapper")
			}
			run(t, true, "upgrade", "--allow-dirty")
			run(t, true, "generate", "profile")
			run(t, true, "doctor")
			if read(t, hook) != authored || !strings.Contains(read(t, wrapper), "func ProtectDocuments(") {
				t.Fatal("upgrade missed field protection or replaced an authored hook")
			}
			write(t, "internal/modules/profile/profile.spec.json", `{"name":"profile","fields":{"privateNote":{"type":"encrypted","exactMatch":true}}}`)
			run(t, false, "generate", "profile")
			if read(t, hook) != authored {
				t.Fatal("rejected blind index changed authored code")
			}
		})
	}
}

func TestDocumentProtectionRequiresUpgrade(t *testing.T) {
	for _, driver := range []string{"mysql", "mongodb"} {
		t.Run(driver, func(t *testing.T) {
			t.Chdir(t.TempDir())
			run(t, true, "new", "registry", "--db", driver)
			t.Chdir("registry")
			run(t, true, "m", "claim", "-f", "title:string!")
			const hook = "internal/modules/claim/hooks.go"
			const spec = "internal/modules/claim/claim.spec.json"
			const writer = "internal/documentdb/adapters.go"
			const wrapper = "internal/store/document_protection.go"
			opener, unit := "internal/documentdb/managed.go", "internal/documentdb/sql.go"
			if driver == "mongodb" {
				opener, unit = "internal/documentdb/mongo_managed.go", "internal/documentdb/mongo.go"
			}
			authored := read(t, hook) + "\n// Reviewed claim rule.\n"
			write(t, hook, authored)
			entry := read(t, "main.go") + "\n// Local service setup.\n"
			write(t, "main.go", entry)
			snapshot := func() map[string]string {
				t.Helper()
				tree := map[string]string{}
				if err := filepath.WalkDir(".", func(name string, d fs.DirEntry, err error) error {
					if err != nil {
						return err
					}
					if !d.IsDir() {
						tree[name] = contentHash([]byte(read(t, name)))
					}
					return nil
				}); err != nil {
					t.Fatal(err)
				}
				return tree
			}
			reject := func(args ...string) {
				t.Helper()
				before := snapshot()
				err := Run(args, io.Discard)
				if err == nil || !strings.Contains(err.Error(), "kimepop-go upgrade") {
					t.Fatalf("%s accepted an unprotected runtime or omitted upgrade guidance: %v", args[0], err)
				}
				if !maps.Equal(before, snapshot()) {
					t.Fatal("rejected operation wrote project files")
				}
			}
			replace := func(name, before, after string) string {
				t.Helper()
				src := read(t, name)
				if !strings.Contains(src, before) {
					t.Fatalf("stale test fixture for %s", name)
				}
				write(t, name, strings.Replace(src, before, after, 1))
				return src
			}

			// A stale opener can mention the correct call in a comment and still
			// register no protected fields. Neither generation path may publish.
			current := replace(opener, "store.ProtectDocuments(ctx, modules)", "store.ProtectDocuments(ctx, nil) // store.ProtectDocuments(ctx, modules)")
			reject("m", "note", "-f", "memo:encrypted")
			reject("add-sub-module", "claim", "review", "-f", "memo:encrypted")
			write(t, opener, current)

			originalWrapper := read(t, wrapper)
			if err := os.Remove(wrapper); err != nil {
				t.Fatal(err)
			}
			run(t, true, "m", "publicNote", "-f", "title:string!")
			reject("m", "note", "-f", "memo:encrypted")
			write(t, wrapper, originalWrapper)

			current = replace(unit, "protection: ", "protection: store.DocumentProtection{}, // ")
			reject("m", "note", "-f", "memo:encrypted")
			write(t, unit, current)

			// The authored module spec may already be edited. Preserve its exact
			// bytes and the current registry until a reviewed upgrade succeeds.
			edited := "{\"name\":\"claim\",\"fields\":{\"title\":\"string!\",\"memo\":\"encrypted\"}}\n"
			write(t, spec, edited)
			current = replace(writer, "return t.protection.Encode(module, id, row)", "return json.Marshal(row) // t.protection.Encode(module, id, row)")
			reject("generate", "claim")
			reject("generate", "--dry-run")
			reject("plan")
			before := snapshot()
			run(t, true, "upgrade", "--allow-dirty", "--dry-run")
			if !maps.Equal(before, snapshot()) {
				t.Fatal("upgrade preview modified the project")
			}
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, writer) != current || read(t, spec) != edited || read(t, hook) != authored || read(t, "main.go") != entry {
				t.Fatal("upgrade failed to repair the managed writer or changed authored source")
			}
			run(t, true, "generate", "claim")
			run(t, true, "m", "note", "-f", "memo:encrypted")
			run(t, true, "doctor")
		})
	}
}

func TestDocumentProtectionRejectsChangedStore(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "service", "--db", "mysql")
	t.Chdir("service")
	run(t, true, "m", "caseFile", "-f", "title:string!")
	const wrapper = "internal/store/document_protection.go"
	const module = "internal/modules/caseFile/module_gen.go"
	const spec = "internal/modules/caseFile/caseFile.spec.json"
	original := read(t, wrapper)
	write(t, wrapper, strings.Replace(original, "return p.fields.encode(module, id, row)", "return DocumentProtection{}.fields.encode(module, id, row)", 1))
	write(t, spec, "{\"name\":\"caseFile\",\"fields\":{\"title\":\"string!\",\"memo\":\"encrypted\"}}\n")
	before := read(t, module)
	err := Run([]string{"generate", "caseFile"}, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "kimepop-go upgrade") || read(t, module) != before {
		t.Fatal("generation must reject a stale field writer before changing the module")
	}
	// Matching generated source is still trusted with Windows line endings.
	write(t, wrapper, strings.ReplaceAll(original, "\n", "\r\n"))
	run(t, true, "generate", "caseFile")
	if read(t, module) == before {
		t.Fatal("reviewed module change was not generated")
	}
}
