package scaffold

import (
	"archive/zip"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"strings"
	"testing"
)

func TestLocalToolchain(t *testing.T) {
	startProject(t)
	run(t, true, "m", "office")
	for _, cmd := range []string{"verify", "test", "benchmark", "build", "package", "serve"} {
		mustContain(t, run(t, true, cmd, "--dry-run"), "go ")
	}
	if _, err := os.Stat("bin"); !os.IsNotExist(err) {
		t.Fatal("dry run produced artifacts")
	}
	write(t, ".env", "PRIVATE_TEST_MARKER=synthetic")
	if err := os.Remove("docs/API.md"); err != nil {
		t.Fatal(err)
	}
	run(t, true, "docs")
	mustContain(t, read(t, "docs/API.md"), "office")
	write(t, "bench_test.go", `package main
import "testing"
func BenchmarkExample(b *testing.B){ for i:=0;i<b.N;i++{} }
`)
	mustContain(t, run(t, true, "benchmark"), "BenchmarkExample")
	run(t, true, "verify")
	run(t, true, "test")
	run(t, true, "build")
	if info, err := os.Stat("bin/inventory"); err != nil || info.Size() == 0 || info.Mode()&0111 == 0 {
		t.Fatal("no executable", err)
	}
	run(t, true, "package")
	z, err := zip.OpenReader("bin/inventory.zip")
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	names := map[string]string{}
	for _, f := range z.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		h := sha256.New()
		if _, err = io.Copy(h, r); err != nil {
			t.Fatal(err)
		}
		r.Close()
		names[f.Name] = fmt.Sprintf("%x", h.Sum(nil))
	}
	if len(names) != 2 || names["inventory"] == "" || names["SHA256SUMS"] == "" {
		t.Fatal("unexpected contents", names)
	}
	r, err := z.Open("SHA256SUMS")
	if err != nil {
		t.Fatal(err)
	}
	b, err := io.ReadAll(r)
	r.Close()
	if err != nil || strings.TrimSpace(string(b)) != names["inventory"]+"  inventory" {
		t.Fatal("manifest mismatch")
	}
	write(t, "broken_test.go", "package main\ninvalid code")
	run(t, false, "test")
	run(t, false, "verify")
}

func TestProtectedRestore(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "warehouse", "--db", "sqlite")
	t.Chdir("warehouse")
	run(t, true, "m", "stock")
	t.Setenv("DATABASE_URL", "source.db")
	t.Setenv("KIMEPOP_BACKUP_PATH", "backup.db")
	run(t, true, "migrate", "create", "initial")
	run(t, true, "migrate", "apply")
	run(t, true, "backup")
	run(t, false, "backup")
	sum := fmt.Sprintf("%x", sha256.Sum256([]byte(read(t, "backup.db"))))
	run(t, true, "restore", "copy.db", sum, "--dry-run")
	run(t, false, "restore", "copy.db", strings.Repeat("0", 64))
	if _, err := os.Stat("copy.db"); !os.IsNotExist(err) {
		t.Fatal("unverified data published")
	}
	run(t, true, "restore", "copy.db", sum)
	run(t, false, "restore", "copy.db", sum)
	t.Setenv("DATABASE_URL", "copy.db")
	run(t, true, "migrate", "verify")
	write(t, "backup.db", "invalid")
	run(t, false, "restore", "bad.db", fmt.Sprintf("%x", sha256.Sum256([]byte("invalid"))))
	if _, err := os.Stat("bad.db"); !os.IsNotExist(err) {
		t.Fatal("unverified restore")
	}
}
