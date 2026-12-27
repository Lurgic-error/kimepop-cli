package scaffold

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/mod/semver"
)

func serviceInventory(root string) (map[string]serviceSpec, error) {
	result := map[string]serviceSpec{}
	entries, err := os.ReadDir(filepath.Join(root, "services"))
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if !e.IsDir() || !pathRE.MatchString(e.Name()) {
			return nil, errors.New("unexpected workspace entry")
		}
		raw, err := os.ReadFile(filepath.Join(root, "services", e.Name(), "service.json"))
		if err != nil {
			return nil, err
		}
		var s serviceSpec
		if json.Unmarshal(raw, &s) != nil || s.Name != e.Name() {
			return nil, errors.New("invalid service metadata")
		}
		result[s.Name] = s
	}
	return result, nil
}

func workspaceTool(command, dir string, dry bool, out io.Writer) error {
	services, err := serviceInventory(dir)
	if err != nil {
		return err
	}
	var targets []string
	for _, name := range slices.Sorted(maps.Keys(services)) {
		if services[name].Runtime == "go" {
			targets = append(targets, "./services/"+name+"/...")
		}
	}
	if len(targets) == 0 {
		return errors.New("workspace has no Go services")
	}
	steps := [][]string{{"build"}}
	if command == "verify" {
		if err := verifyGateway(dir); err != nil {
			return err
		}
		steps = append(steps, []string{"vet"}, []string{"test", "-race", "-count=1"})
	}
	for _, step := range steps {
		args := append(step, targets...)
		fmt.Fprintln(out, "go", strings.Join(args, " "))
		if !dry {
			c := exec.Command("go", args...)
			c.Dir = dir
			c.Stdout = out
			c.Stderr = out
			if err := c.Run(); err != nil {
				return err
			}
		}
	}
	return nil
}

func readRelease(dir string) (workspaceRelease, error) {
	var r workspaceRelease
	raw, err := os.ReadFile(filepath.Join(dir, "release.json"))
	if err != nil {
		return r, err
	}
	if json.Unmarshal(raw, &r) != nil || r.Files["go.work"] == "" || r.Files["registry.json"] == "" {
		return r, errors.New("missing generated workspace baseline")
	}
	for k := range r.Files {
		if !fs.ValidPath(k) || k == "." || strings.Contains(k, "\\") {
			return r, errors.New("invalid workspace path")
		}
	}
	return r, nil
}

// Preserve local additions and edits to authored files. A local change to
// generated code or a collision with a new file requires manual resolution.
func preserveWorkspace(src, dst string, actual, base, next map[string]string, r relocation) error {
	// Preserve untracked directories and restricted permissions. Do not recreate
	// generated directories that only belonged to a removed service or module.
	managed := map[string]bool{}
	for name := range base {
		for d := path.Dir(name); d != "." && d != "/"; d = path.Dir(d) {
			managed[d] = true
		}
	}
	if err := filepath.WalkDir(src, func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.IsDir() || src == file {
			return nil
		}
		rel, err := filepath.Rel(src, file)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, r.redirect(filepath.ToSlash(rel)))
		if _, err = os.Stat(target); os.IsNotExist(err) {
			if managed[filepath.ToSlash(rel)] {
				return nil
			}
			if err = os.Mkdir(target, 0700); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		return os.Chmod(target, info.Mode().Perm())
	}); err != nil {
		return err
	}
	for k := range base {
		if actual[k] == "" {
			return fmt.Errorf("missing tracked file %s", k)
		}
	}
	for _, k := range slices.Sorted(maps.Keys(actual)) {
		dest := r.redirect(k)
		if dest != k && actual[dest] != "" {
			return fmt.Errorf("relocation collision %s", dest)
		}
		if actual[k] == base[k] {
			if next[dest] != "" {
				info, err := os.Stat(filepath.Join(src, k))
				if err != nil {
					return err
				}
				if err = os.Chmod(filepath.Join(dst, dest), info.Mode().Perm()); err != nil {
					return err
				}
			}
			continue
		}
		if base[k] != "" {
			parts := strings.SplitN(dest, "/", 3)
			if len(parts) != 3 || parts[0] != "services" || next[dest] == "" || !(strings.HasSuffix(k, ".go") || strings.HasSuffix(k, ".md")) {
				return fmt.Errorf("conflicting local edit %s", k)
			}
			state := path.Join("services", parts[1], stateFile)
			var project projectState
			raw, err := os.ReadFile(filepath.Join(dst, state))
			if err != nil || json.Unmarshal(raw, &project) != nil || project.Authored[parts[2]] == "" {
				return fmt.Errorf("generated file edited %s", k)
			}
		} else if next[dest] != "" {
			return fmt.Errorf("new generated file collides with %s", k)
		}
		file := filepath.Join(src, k)
		target := filepath.Join(dst, dest)
		if strings.HasPrefix(k, "services/") {
			name, _, _ := strings.Cut(strings.TrimPrefix(dest, "services/"), "/")
			if next[path.Join("services", name, "service.json")] == "" {
				return fmt.Errorf("service has local work %s", name)
			}
		}
		if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
			return err
		}
		if err := copyLocalFile(file, target, base[k] != ""); err != nil {
			return err
		}
		if dest != k && strings.HasSuffix(k, ".go") {
			if err := r.rewriteImports(target); err != nil {
				return err
			}
		}
	}
	return nil
}

func copyLocalFile(src, dst string, overwrite bool) error {
	f, err := os.Open(src)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	flags := os.O_WRONLY | os.O_CREATE | os.O_EXCL
	if overwrite {
		flags = os.O_WRONLY | os.O_TRUNC
	}
	out, err := os.OpenFile(dst, flags, 0600)
	if err != nil {
		return err
	}
	if _, err = io.Copy(out, f); err == nil {
		err = out.Chmod(info.Mode().Perm())
	}
	closeErr := out.Close()
	return errors.Join(err, closeErr)
}

func workspaceChanges(src, dst string, base, next map[string]string, out io.Writer) (bool, error) {
	old, err := serviceInventory(src)
	if err != nil {
		return false, err
	}
	current, err := serviceInventory(dst)
	if err != nil {
		return false, err
	}
	risky := false
	for _, name := range slices.Sorted(maps.Keys(current)) {
		if _, ok := old[name]; !ok {
			fmt.Fprintln(out, "add service", name)
		}
	}
	for _, name := range slices.Sorted(maps.Keys(old)) {
		a, b := old[name], current[name]
		if b.Name == "" {
			fmt.Fprintln(out, "remove service", name)
			risky = true
			continue
		}
		if a.Runtime != b.Runtime || a.Database != b.Database || a.DatabaseName != b.DatabaseName {
			return false, fmt.Errorf("database or runtime change requires migration for %s", name)
		}
		if a.ContractVersion != "" && semver.Compare(b.ContractVersion, a.ContractVersion) < 0 {
			return false, fmt.Errorf("contract downgrade for %s", name)
		}
		for _, k := range []string{"openapi.json", "asyncapi.json", "private.json", "operations.json"} {
			file := path.Join("services", name, k)
			if base[file] != next[file] {
				if a.ContractVersion != "" && semver.Compare(b.ContractVersion, a.ContractVersion) <= 0 {
					return false, fmt.Errorf("increase contract version for %s", name)
				}
				fmt.Fprintln(out, "contract change", name)
				risky = true
				break
			}
		}
	}
	for _, k := range slices.Sorted(maps.Keys(base)) {
		if base[k] != next[k] {
			if next[k] == "" {
				risky = true
				fmt.Fprintln(out, "remove", k)
			} else {
				fmt.Fprintln(out, "update", k)
			}
			if strings.HasSuffix(k, ".spec.json") || strings.HasSuffix(k, "/service.json") {
				risky = true
			}
		}
	}
	for _, k := range slices.Sorted(maps.Keys(next)) {
		if base[k] == "" {
			fmt.Fprintln(out, "add", k)
		}
	}
	return risky, nil
}

func syncWorkspace(input, dir string, o options, out io.Writer) error {
	dir, err := filepath.Abs(dir)
	if err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || dir == filepath.Dir(dir) {
		return errors.New("expected workspace directory")
	}
	lock := dir + ".kimepop-sync"
	if err = os.Mkdir(lock, 0700); err != nil {
		return err
	}
	defer os.Remove(lock)
	actual, err := workspaceHashes(dir)
	if err != nil {
		return err
	}
	base, err := readRelease(dir)
	if err != nil {
		return err
	}
	backup, err := os.MkdirTemp(filepath.Dir(dir), ".kimepop-previous-*")
	if err != nil {
		return err
	}
	keep := false
	defer func() {
		if !keep {
			os.RemoveAll(backup)
		}
	}()
	stage := filepath.Join(backup, "workspace")
	if err = generateWorkspace(input, stage, options{}, io.Discard); err != nil {
		return err
	}
	next, err := readRelease(stage)
	if err != nil {
		return err
	}
	report := out
	if o.jsonOutput {
		report = io.Discard
	}
	r, err := planRelocation(dir, stage, o, base.Files, next.Files, report)
	if err != nil {
		return err
	}
	if err = preserveWorkspace(dir, stage, actual, base.Files, next.Files, r); err != nil {
		return err
	}
	risky, err := workspaceChanges(dir, stage, base.Files, next.Files, report)
	if err != nil {
		return err
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(pretty([]any{dir, actual, base, next, o.rename, o.move})))
	if o.jsonOutput {
		return workspaceReview(out, "sync", dir, stage, base.Files, next.Files, digest, risky)
	}
	if risky {
		fmt.Fprintln(out, "review required --approve", digest)
	}
	if o.dry {
		return nil
	}
	if (risky || o.approve != "") && digest != o.approve {
		return errors.New("missing or stale workspace approval")
	}
	if err = os.Chmod(stage, info.Mode().Perm()); err != nil {
		return err
	}
	current, err := workspaceHashes(dir)
	if err != nil {
		return err
	}
	latest, err := readRelease(dir)
	if err != nil || !maps.Equal(current, actual) || !maps.Equal(latest.Files, base.Files) || latest.Generator != base.Generator {
		return errors.New("workspace changed during sync")
	}
	if err = exchangeWorkspace(stage, dir); err != nil {
		return err
	}
	keep = true
	fmt.Fprintln(out, "previous tree", stage)
	return nil
}
