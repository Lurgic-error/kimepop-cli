package scaffold

import (
	"os"
	"slices"
	"strings"
	"testing"
)

func TestOperatorCommandHelp(t *testing.T) {
	t.Chdir(t.TempDir())
	help := run(t, true, "--help")
	for _, args := range [][]string{nil, {"help"}, {"-h"}} {
		if run(t, true, args...) != help {
			t.Fatal("inconsistent launcher help")
		}
	}
	for _, obsolete := range []string{"Writing commands accept --dry-run", "Use --force on add/generate", "tenant-operation review|apply|status ID", "indexes plan|status|apply MODULE [--approve", "build-service", "preview-index"} {
		if strings.Contains(help, obsolete) {
			t.Errorf("obsolete or internal usage %q", obsolete)
		}
	}
	for _, required := range []string{
		"-v | -V | --version", "build-design DESIGN [-o ZIP]", "indexes plan|status MODULE [--json]",
		"indexes apply MODULE --approve DIGEST", "KIMEPOP_MIGRATION_ACTOR",
		"tenant-operation review", "tenant-operation apply", "tenant-operation status ID",
		"workspace sync MANIFEST.json DESTINATION", "--rename OLD=NEW", "--move SOURCE/MODULE=DESTINATION",
		"extension test | extension docs", "extension run NAME COMMAND", "--database", "default postgres",
		"KIMEPOP_NODE_CLI", "gui --project", "--designer", "add-module", "add-sub-module", "generate", "authored hooks",
		"archive and api-key", "--dry-run",
	} {
		if !strings.Contains(help, required) {
			t.Errorf("missing operator guidance %q", required)
		}
	}
}

func TestIndependentCommandHelp(t *testing.T) {
	t.Chdir(t.TempDir())
	for _, row := range []struct{ command, usage string }{
		{"field-types", "field-types"}, {"completion", "completion bash|zsh|fish"}, {"spec-schema", "spec-schema"},
		{"version", "--version"}, {"api-key", "api-key issue ID"}, {"archive", "archive put|verify FILE SHA256"},
	} {
		t.Run(row.command, func(t *testing.T) {
			long := run(t, true, row.command, "--help")
			if !strings.Contains(long, row.usage) || long != run(t, true, row.command, "-h") {
				t.Error("missing command help")
			}
		})
	}
	if entries, err := os.ReadDir("."); err != nil || len(entries) != 0 {
		t.Fatal("reading help wrote files")
	}
}

func TestOfflineUsageMatchesAllowedCommands(t *testing.T) {
	for _, name := range []string{"GOPROXY", "GONOPROXY", "GOSUMDB", "GOTOOLCHAIN", "GOVCS"} {
		t.Setenv(name, os.Getenv(name))
	}
	help := run(t, true, "help")
	_, list, ok := strings.Cut(help, "Offline command names\n")
	if !ok {
		t.Fatal("missing offline allowlist")
	}
	allowed := strings.Fields(list)
	if len(allowed) != len(slices.Compact(slices.Sorted(slices.Values(allowed)))) {
		t.Fatal("duplicate offline command")
	}
	for _, command := range strings.Fields(strings.TrimSuffix(strings.TrimPrefix(run(t, true, "completion", "bash"), "complete -W '"), "' kimepop-go\n")) {
		if slices.Contains(allowed, command) != (OfflineCommand([]string{command}) == nil) {
			t.Errorf("offline help disagrees on %q", command)
		}
	}
	for _, command := range allowed {
		if OfflineCommand([]string{command}) != nil {
			t.Errorf("unsupported offline command %q", command)
		}
	}
	for _, denied := range []string{"serve", "migrate", "backup", "tenant-operation", "--version", "field-types"} {
		if OfflineCommand([]string{denied}) == nil {
			t.Errorf("unexpected change to restricted offline command %q", denied)
		}
	}
}
