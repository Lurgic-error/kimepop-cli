package scaffold

import (
	"slices"
	"strings"
	"testing"
)

func TestPublicCommandCompletions(t *testing.T) {
	// Include the launcher commands and public aliases. The stdin workers
	// build-service and preview-index are intentionally absent.
	public := strings.Fields(`
		add add-iam add-module add-sub-module api-diff api-key archive backfill-numbers backup
		benchmark build build-design completion contract create-project deploy dev diff docs
		doctor extension field-types fixtures fmt g generate graph gui handbook help import-node indexes
		init inspect lint m migrate migrate-fields new oidc-profile package permissions plan
		privacy recover-source release remove restore rollback routes sdk seed serve source-history
		spec-diff spec-migrate spec-schema tenant-operation test testkit upgrade validate verify
		version workflow workspace workspace-status
	`)
	for _, shell := range []struct{ name, prefix, suffix string }{
		{"bash", "complete -W '", "' kimepop-go\n"},
		{"zsh", "#compdef kimepop-go\n_arguments '1:command:(", ")'\n"},
		{"fish", "complete -c kimepop-go -f -n '__fish_use_subcommand' -a '", "'\n"},
	} {
		t.Run(shell.name, func(t *testing.T) {
			out := run(t, true, "completion", shell.name)
			list, start := strings.CutPrefix(out, shell.prefix)
			list, end := strings.CutSuffix(list, shell.suffix)
			if !start || !end {
				t.Fatalf("unexpected completion format %q", out)
			}
			got := strings.Fields(list)
			slices.Sort(got)
			if !slices.Equal(got, public) {
				t.Errorf("expected %d public commands and aliases exactly once, got %d: %v", len(public), len(got), got)
			}
		})
	}
}
