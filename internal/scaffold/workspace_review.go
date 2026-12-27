package scaffold

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"slices"
	"strings"
)

// A malformed preview must never fall through to an unreviewed write.
func workspaceReviewFlags(args, pos []string, o options) error {
	if !o.explicit["json"] && !o.explicit["approve"] {
		return nil
	}
	seen := map[string]bool{}
	for _, arg := range args {
		if !strings.HasPrefix(arg, "-") {
			continue
		}
		key, _, _ := strings.Cut(strings.TrimLeft(arg, "-"), "=")
		if o.explicit[key] && seen[key] {
			return errors.New("supply each workspace option once")
		}
		seen[key] = true
	}
	if o.explicit["approve"] {
		if _, err := hex.DecodeString(o.approve); err != nil || len(o.approve) != 64 {
			return errors.New("supply the exact reviewed workspace digest")
		}
	}
	if o.explicit["json"] {
		up := len(pos) == 2 && pos[0] == "up" && o.envDir != ""
		if !o.jsonOutput || o.explicit["approve"] || (!o.dry && (!up || o.explicit["dry-run"])) {
			return errors.New("use --json for a workspace --dry-run or a local service launch")
		}
	}
	return nil
}

// The console receives only identifiers, counts and generated relative paths.
// Metadata, API payloads, settings and absolute host paths stay on the host.
func workspaceReview(out io.Writer, operation, source, stage string, base, next map[string]string, approval string, risky bool) error {
	current, err := serviceInventory(stage)
	if err != nil {
		return err
	}
	var previous map[string]serviceSpec
	if source != "" {
		previous, err = serviceInventory(source)
		if err != nil {
			return err
		}
	}
	services, files := []object{}, []object{}
	added, removed := []string{}, []string{}
	counts := map[string]int{}
	for _, file := range slices.Sorted(maps.Keys(next)) {
		if tail, ok := strings.CutPrefix(file, "services/"); ok && strings.HasSuffix(tail, ".spec.json") {
			name, rel, _ := strings.Cut(tail, "/")
			if strings.HasPrefix(rel, "internal/modules/") {
				counts[name]++
			}
		}
		if base[file] != next[file] {
			change := "update"
			if base[file] == "" {
				change = "add"
			}
			files = append(files, object{"name": file, "change": change})
		}
	}
	for _, file := range slices.Sorted(maps.Keys(base)) {
		if _, ok := next[file]; !ok {
			files = append(files, object{"name": file, "change": "remove"})
		}
	}
	if operation == "create" {
		files = append(files, object{"name": "release.json", "change": "add"})
	} else if !maps.Equal(base, next) {
		files = append(files, object{"name": "release.json", "change": "update"})
	}
	for _, name := range slices.Sorted(maps.Keys(current)) {
		spec := current[name]
		// External owners can carry arbitrary database metadata. The review
		// only names the drivers that this workspace actually manages.
		database := ""
		if spec.Runtime == "go" {
			database = spec.Database
		}
		services = append(services, object{"name": name, "runtime": spec.Runtime, "database": database, "modules": counts[name]})
		if _, ok := previous[name]; !ok {
			added = append(added, name)
		}
	}
	for _, name := range slices.Sorted(maps.Keys(previous)) {
		if _, ok := current[name]; !ok {
			removed = append(removed, name)
		}
	}
	return json.NewEncoder(out).Encode(object{
		"operation": operation, "approval": approval, "risky": risky, "services": services,
		"added": added, "removed": removed, "files": files,
	})
}
