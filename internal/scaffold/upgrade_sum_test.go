package scaffold

import (
	"strings"
	"testing"
)

func TestUpgradeChecksumIntegrity(t *testing.T) {
	startProject(t)
	original := read(t, "go.sum")
	if plan := run(t, true, "upgrade", "--dry-run"); plan != "" {
		t.Errorf("fresh project has spurious upgrade %q", plan)
	}
	entries := strings.SplitAfterN(original, "\n", 2)
	extra := "example.org/extra v1.2.3 h1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n"
	write(t, "go.sum", extra+entries[1])
	run(t, true, "upgrade", "--allow-dirty")
	merged := read(t, "go.sum")
	if !strings.Contains(merged, extra) || strings.Count(merged, entries[0]) != 1 {
		t.Error("lost project checksum or failed to restore missing dependency")
	}
	if output := run(t, true, "upgrade", "--dry-run"); output != "" {
		t.Errorf("upgrade not repeatable %s", output)
	}
	fields := strings.Fields(entries[0])
	conflict := strings.Replace(original, fields[2], "h1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", 1)
	write(t, "go.sum", conflict)
	state := read(t, stateFile)
	for _, mode := range []string{"--dry-run", "--allow-dirty"} {
		var out strings.Builder
		err := Run([]string{"upgrade", mode}, &out)
		if err == nil || !strings.Contains(err.Error(), "go.sum") || !strings.Contains(err.Error(), fields[0]) {
			t.Errorf("%s accepted conflicting checksum or gave no dependency diagnostic: %v", mode, err)
		}
		if read(t, "go.sum") != conflict || read(t, stateFile) != state {
			t.Errorf("%s wrote despite conflict", mode)
		}
	}
}

func TestUpgradeSecurityEntrypoint(t *testing.T) {
	previous := read(t, "testdata/previous_main.go.txt")
	startProject(t)
	original := strings.ReplaceAll(previous, source, "kimepop.local/inventory")
	write(t, "main.go", original)
	run(t, true, "upgrade", "--allow-dirty")
	upgraded := read(t, "main.go")
	for _, op := range []string{"tenant-config", "audit-sign", "OIDC_DISCOVERY", "account-worker"} {
		if !strings.Contains(upgraded, op) {
			t.Errorf("missing %s after upgrading default main", op)
		}
	}
	authored := original + "\n// authored wiring\n"
	write(t, "main.go", authored)
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") != authored {
		t.Fatal("changed authored wiring")
	}
}

func TestUpgradeFederationEntrypoint(t *testing.T) {
	previous := read(t, "testdata/before_federation.txt")
	startProject(t)
	current := read(t, "main.go")
	mustContain(t, current, "KIMEPOP_WORKLOAD_ISSUERS", "core.DiscoverFederation", "core.SyncLDAP", "directory-sync")
	original := strings.ReplaceAll(previous, source, "kimepop.local/inventory")
	write(t, "main.go", original)
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") != current {
		t.Fatal("old starter did not upgrade to the current security configuration")
	}
	authored := original + "\n// private wiring\n"
	write(t, "main.go", authored)
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") != authored {
		t.Fatal("changed authored wiring")
	}
}

func TestUpgradeShutdownFailure(t *testing.T) {
	for _, driver := range []string{"sqlite", "postgres", "mysql", "mongodb"} {
		t.Run(driver, func(t *testing.T) {
			t.Chdir(t.TempDir())
			run(t, true, "new", "service", "--db", driver)
			t.Chdir("service")
			current := read(t, "main.go")
			const logLine = `slog.Error("Shutdown", "error", err)`
			previous := strings.Replace(current, logLine+"\n\t\t\tos.Exit(1)", logLine, 1)
			if current == previous {
				t.Fatal("a drain timeout must fail the process")
			}
			write(t, "main.go", previous)
			run(t, true, "upgrade", "--dry-run")
			if read(t, "main.go") != previous {
				t.Fatal("preview changed the starter")
			}
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, "main.go") != current {
				t.Fatal("unchanged starter still reports success on a timeout")
			}
			custom := previous + "\n// local startup controls\n"
			write(t, "main.go", custom)
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, "main.go") != custom {
				t.Fatal("upgrade replaced authored startup")
			}
		})
	}
}
