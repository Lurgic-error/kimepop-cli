package scaffold

import (
	"encoding/json"
	"errors"
	"io"
	"strings"
	"unicode/utf8"

	kimepop "github.com/Lurgic-error/kimepop-cli"
)

// Search embedded documentation without reading a project or executing its hooks.
func handbook(args []string, out io.Writer) error {
	if len(args) != 1 || utf8.RuneCountInString(args[0]) > 200 {
		return errors.New("use handbook TERM")
	}
	terms := strings.Fields(strings.ToLower(args[0]))
	if len(terms) == 0 || len(terms) > 12 {
		return errors.New("enter 1–12 search terms")
	}
	files, err := kimepop.Assets.ReadDir("docs")
	if err != nil {
		return err
	}
	hits := []object{}
	for _, f := range files {
		if f.IsDir() || !strings.HasSuffix(f.Name(), ".md") {
			continue
		}
		name := "docs/" + f.Name()
		title, code, matched := f.Name(), false, false
		for i, line := range strings.Split(string(asset(name)), "\n") {
			if strings.HasPrefix(line, "```") {
				code = !code
			}
			if !code && strings.HasPrefix(line, "#") {
				if marks, heading, ok := strings.Cut(line, " "); ok && len(marks) <= 6 && strings.Trim(marks, "#") == "" {
					title = heading
					matched = false
				}
			}
			if matched {
				continue
			}
			text := strings.ToLower(title + " " + line)
			matched = true
			for _, term := range terms {
				if !strings.Contains(text, term) {
					matched = false
					break
				}
			}
			if !matched {
				continue
			}
			snippet := []rune(line)
			before, _, found := strings.Cut(strings.ToLower(line), terms[0])
			start := 0
			if found {
				start = max(0, utf8.RuneCountInString(before)-70)
			}
			hits = append(hits, object{"path": name, "line": i + 1, "title": title, "excerpt": string(snippet[start:min(len(snippet), start+220)])})
		}
	}
	return json.NewEncoder(out).Encode(hits)
}
