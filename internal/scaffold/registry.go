package scaffold

import (
	"crypto/sha256"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/mod/semver"
)

func (w workspacePlan) checkDependencies() error {
	specs := map[string]serviceSpec{}
	for _, s := range w.services {
		v := s.spec.ContractVersion
		if v != "" && (!semver.IsValid(v) || semver.Canonical(v) != v) {
			return fmt.Errorf("invalid contract version for %s", s.spec.Name)
		}
		specs[s.spec.Name] = s.spec
	}
	active, done := map[string]bool{}, map[string]bool{}
	var visit func(string) error
	visit = func(name string) error {
		if active[name] {
			return fmt.Errorf("circular service dependency at %s", name)
		}
		if done[name] {
			return nil
		}
		active[name] = true
		for _, dep := range slices.Sorted(maps.Keys(specs[name].Requires)) {
			if v := specs[name].Requires[dep]; v == "" || v != specs[dep].ContractVersion {
				return fmt.Errorf("%s requires unavailable contract %s %s", name, dep, v)
			}
			if err := visit(dep); err != nil {
				return err
			}
		}
		delete(active, name)
		done[name] = true
		return nil
	}
	for _, s := range w.services {
		if err := visit(s.spec.Name); err != nil {
			return err
		}
	}
	return nil
}

type workspaceRelease struct {
	Generator string            `json:"generator"`
	Files     map[string]string `json:"files"`
}

func workspaceHashes(dir string) (map[string]string, error) {
	files := map[string]string{}
	err := filepath.WalkDir(dir, func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("unsupported workspace file %s", name)
		}
		rel, err := filepath.Rel(dir, name)
		if err != nil {
			return err
		}
		if rel == "release.json" {
			return nil
		}
		f, err := os.Open(name)
		if err != nil {
			return err
		}
		defer f.Close()
		hash := sha256.New()
		if _, err = io.Copy(hash, f); err != nil {
			return err
		}
		files[filepath.ToSlash(rel)] = fmt.Sprintf("%x", hash.Sum(nil))
		return nil
	})
	return files, err
}

func (w workspacePlan) writeInventory(dir string) error {
	var dot strings.Builder
	dot.WriteString("digraph services {\n")
	registry := object{}
	permissions := []object{}
	for _, s := range w.services {
		name := s.spec.Name
		fmt.Fprintf(&dot, "  %q;\n", name)
		for _, dep := range slices.Sorted(maps.Keys(s.spec.Requires)) {
			fmt.Fprintf(&dot, "  %q -> %q [label=%q];\n", name, dep, s.spec.Requires[dep])
		}
		contracts := object{}
		for _, k := range []string{"openapi.json", "private.json", "asyncapi.json"} {
			if f, ok := s.files[k]; ok {
				contracts[k] = fmt.Sprintf("%x", sha256.Sum256(f.data))
			}
		}
		registry[name] = object{"version": s.spec.ContractVersion, "requires": s.spec.Requires, "contracts": contracts}
		for _, op := range s.operations {
			permissions = append(permissions, object{"service": name, "operation": op.ID, "permission": op.Permission, "private": op.Private, "anonymous": op.Anonymous})
		}
		for _, key := range slices.Sorted(maps.Keys(s.project.modules)) {
			for _, r := range s.project.modules[key].Routes {
				permissions = append(permissions, object{"service": name, "module": key, "action": r.Action, "permission": r.Permission})
			}
		}
	}
	dot.WriteString("}\n")
	for name, data := range map[string][]byte{"compose.api.json": w.applications(), "compose.json": w.compose(), "registry.json": pretty(registry), "permissions.json": pretty(permissions), "dependencies.dot": []byte(dot.String())} {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0644); err != nil {
			return err
		}
	}
	if err := w.writeGateway(dir); err != nil {
		return err
	}
	hashes, err := workspaceHashes(dir)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "release.json"), pretty(workspaceRelease{version, hashes}), 0644)
}
