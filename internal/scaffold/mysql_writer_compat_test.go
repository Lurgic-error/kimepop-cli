package scaffold

import (
	"strings"
	"testing"
)

// Reconstruct the writer emitted before SQL Server deadlock classification.
// The protected MySQL write and receipt paths did not change in that revision.
func priorMySQLWriter(t *testing.T, current string) string {
	t.Helper()
	before, rest, found := strings.Cut(current, "\t\t// The Microsoft driver's 1205")
	_, after, ends := strings.Cut(rest, "\t\t// InnoDB selects")
	if !found || !ends {
		t.Fatal("review the previous writer fixture")
	}
	prior := before + "\t\t// InnoDB selects" + after
	prior = strings.Replace(prior, "if victim || (s.Engine", "if (s.Engine", 1)
	return strings.Replace(prior, "\t\t\tif victim {\n\t\t\t\treturn false, app.ErrConflict\n\t\t\t}\n", "", 1)
}

func TestPriorMySQLWriter(t *testing.T) {
	for _, tc := range []struct{ name, fields, options string }{
		{"vault", "name:string!,note:encrypted", "{}"},
		{"ledger", "name:string!", "{\"idempotencySeconds\":300}"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Chdir(t.TempDir())
			run(t, true, "new", tc.name, "--db", "mysql")
			t.Chdir(tc.name)
			run(t, true, "m", "claim", "-f", tc.fields, "--module-options", tc.options)
			const path = "internal/documentdb/sql.go"
			prior := priorMySQLWriter(t, read(t, path))
			write(t, path, prior)
			run(t, true, "generate", "claim")
			if read(t, path) != prior {
				t.Fatal("ordinary generation changed an installed writer")
			}
			for _, changed := range []string{
				strings.Replace(prior, "protection: s.protection,", "", 1),
				strings.ReplaceAll(prior, "kimepop.local/"+tc.name, source),
				strings.ReplaceAll(prior, "kimepop.local/"+tc.name, "github.com/Lurgic-error/kimepop"),
				strings.Replace(prior, "deadlock.Number == 1213", "deadlock.Number == 1205", 1),
			} {
				if prior == changed {
					t.Fatal("missing writer modification")
				}
				write(t, path, changed)
				if refusal := refused(t, "generate", "claim"); !strings.Contains(refusal, "cannot verify") ||
					!strings.Contains(refusal, path) || read(t, path) != changed {
					t.Fatal("a modified writer must require a reviewed upgrade")
				}
			}
		})
	}
}
