package scaffold

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

func TestAdapterManifest(t *testing.T) {
	t.Setenv("GOWORK", "off")
	startProject(t)
	first, sum := read(t, "go.mod"), read(t, "go.sum")
	preview := run(t, true, "extension", "install", "adapters", "--dry-run")
	mustContain(t, preview, "would update go.mod", "would update go.sum")
	if read(t, "go.mod") != first || read(t, "go.sum") != sum {
		t.Fatal("preview changed module dependencies")
	}
	run(t, true, "extension", "install", "adapters")
	mustContain(t, read(t, "go.mod"), "github.com/go-sql-driver/mysql", "go.mongodb.org/mongo-driver/v2", "github.com/microsoft/go-mssqldb")
	checkGoMod(t, "tidy", "-diff")
	run(t, true, "g")
	for _, args := range [][]string{{"upgrade", "--dry-run"}, {"extension", "install", "adapters", "--dry-run"}} {
		if out := run(t, true, args...); out != "" {
			t.Fatalf("%v changed an installed project: %s", args, out)
		}
	}
	// Older generator versions installed the adapter sources alone.
	write(t, "go.mod", first)
	write(t, "go.sum", sum)
	run(t, true, "extension", "install", "adapters")
	checkGoMod(t, "tidy", "-diff")
}

func TestAdapterPreservesDependencies(t *testing.T) {
	startProject(t)
	extra := "example.org/extra v1.2.3"
	replacement := "replace example.org/extra => ../extra"
	initial := read(t, "go.mod") + "\n// Local feature\nrequire " + extra + "\n\n" + replacement + "\n"
	initialSum := read(t, "go.sum") + extra + " h1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n"
	write(t, "go.mod", initial)
	driver := "github.com/go-sql-driver/mysql"
	version := manifestEntries(t, asset("go.mod"), asset("go.sum"))[driver]
	bad := initialSum + driver + " " + version + " h1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n"
	write(t, "go.sum", bad)
	for _, args := range [][]string{{"extension", "install", "adapters", "--dry-run"}, {"extension", "install", "adapters"}} {
		run(t, false, args...)
		if _, err := os.Stat("internal/addons/adapters"); !os.IsNotExist(err) || read(t, "go.mod") != initial || read(t, "go.sum") != bad {
			t.Fatal("checksum conflict changed the project")
		}
	}
	write(t, "go.sum", initialSum)
	run(t, true, "extension", "install", "adapters")
	mustContain(t, read(t, "go.mod"), "// Local feature", extra, replacement, "github.com/go-sql-driver/mysql")
	if !strings.HasPrefix(read(t, "go.sum"), initialSum) {
		t.Fatal("adapter installation discarded local checksums")
	}
	// Checking an installed adapter must not rewrite project formatting.
	write(t, "go.mod", read(t, "go.mod")+"\n\n// Private deployment notes\n")
	if out := run(t, true, "extension", "install", "adapters", "--dry-run"); out != "" {
		t.Fatalf("unstable package repair: %s", out)
	}
}

func TestInstallBusinessPackages(t *testing.T) {
	startProject(t)
	run(t, false, "extension", "install", "../wrong")
	names := []string{"payments", "ledger", "geo", "cases", "licensing", "inspections", "syncing", "locale", "exchange", "assist", "adapters"}
	for _, name := range names {
		run(t, true, "extension", "install", name, "--dry-run")
		if _, err := os.Stat("internal/addons/" + name); !os.IsNotExist(err) {
			t.Fatal("preview wrote addon")
		}
		run(t, true, "extension", "install", name)
	}
	if b, err := exec.Command("go", "test", "-count=1", "./internal/addons/...").CombinedOutput(); err != nil {
		t.Fatal(err, string(b))
	}
	path := "internal/addons/payments/payments.go"
	code := read(t, path) + "\n// application policy\n"
	write(t, path, code)
	run(t, false, "extension", "install", "payments")
	run(t, true, "g")
	if read(t, path) != code {
		t.Fatal("lost authored changes")
	}
}
