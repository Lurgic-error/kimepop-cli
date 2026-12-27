package scaffold

import (
	"cmp"
	"encoding/json"
	"errors"
	"io"
	"os"
	"slices"
	"strings"
	"unicode/utf8"

	"golang.org/x/mod/semver"
)

type extensionListing struct {
	Name        string `json:"name"`
	Version     string `json:"version"`
	Publisher   string `json:"publisher"`
	Description string `json:"description"`
	File        string `json:"file"`
}

// Search is independent of any project. Verify every candidate before
// filtering or emitting results so a failed catalogue has no partial output.
func searchExtensions(args []string, out io.Writer) error {
	if len(args) < 1 || len(args) > 2 || strings.TrimSpace(args[0]) == "" {
		return errors.New("use extension search DIRECTORY [TERM]")
	}
	term := ""
	if len(args) == 2 {
		term = strings.ToLower(strings.TrimSpace(args[1]))
	}
	info, err := os.Lstat(args[0])
	if err != nil || !info.IsDir() {
		return errors.New("choose a local extension directory")
	}
	root, err := os.OpenRoot(args[0])
	if err != nil {
		return err
	}
	defer root.Close()
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	entries, err := dir.ReadDir(1025)
	if err != nil && err != io.EOF {
		return err
	}
	if len(entries) > 1024 {
		return errors.New("extension directory exceeds 1024 entries")
	}
	publishers := map[string]string{}
	seen := map[string]bool{}
	results := []extensionListing{}
	var total int64
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasSuffix(strings.ToLower(name), ".json") {
			continue
		}
		info, err := root.Lstat(name)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 8<<20 || !utf8.ValidString(name) {
			return errors.New("invalid extension file")
		}
		total += info.Size()
		if total > 64<<20 {
			return errors.New("extension catalogue exceeds 64 MiB")
		}
		raw, err := root.ReadFile(name)
		if err != nil {
			return err
		}
		var packet extensionBundle
		if err := decodeExtension(raw, &packet); err != nil {
			return err
		}
		m, err := verifyExtension(packet)
		if err != nil {
			return err
		}
		id := m.Name + "@" + semver.Canonical(m.Version)
		if previous, ok := publishers[m.Name]; seen[id] || ok && previous != packet.Key {
			return errors.New("duplicate extension version or conflicting publisher")
		}
		seen[id] = true
		publishers[m.Name] = packet.Key
		if term == "" || slices.ContainsFunc([]string{m.Name, m.Description, packet.Key, m.Version}, func(s string) bool { return strings.Contains(strings.ToLower(s), term) }) {
			results = append(results, extensionListing{m.Name, m.Version, packet.Key, m.Description, name})
		}
	}
	slices.SortFunc(results, func(a, b extensionListing) int {
		if c := cmp.Compare(a.Name, b.Name); c != 0 {
			return c
		}
		return semver.Compare(b.Version, a.Version)
	})
	return json.NewEncoder(out).Encode(results)
}
