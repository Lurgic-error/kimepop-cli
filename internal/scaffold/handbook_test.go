package scaffold

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestIndependentHandbook(t *testing.T) {
	t.Chdir(t.TempDir())
	for _, term := range []string{"warehouse", "signed bundles", "saved changes"} {
		var rows []struct {
			Path, Title, Excerpt string
			Line                 int
		}
		if json.Unmarshal([]byte(run(t, true, "handbook", term)), &rows) != nil || len(rows) == 0 {
			t.Fatal(term)
		}
		for _, r := range rows {
			if !strings.HasPrefix(r.Path, "docs/") || r.Line <= 0 || r.Title == "" {
				t.Fatal("missing reference")
			}
		}
	}
	run(t, false, "handbook", " ")
	run(t, false, "handbook", "more", "arguments")
}

func TestGoWalkthroughIndex(t *testing.T) {
	t.Chdir(t.TempDir())
	guide := string(asset("docs/DEVELOPER-TASKS.md"))
	for _, part := range strings.Split(guide, "\n## ")[1:] {
		title, _, _ := strings.Cut(part, "\n")
		var rows []struct{ Path, Title string }
		if err := json.Unmarshal([]byte(run(t, true, "handbook", title)), &rows); err != nil {
			t.Fatal(err)
		}
		found := false
		for _, row := range rows {
			if row.Path == "docs/DEVELOPER-TASKS.md" && row.Title == title {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("missing walkthrough %q", title)
		}
	}
}
