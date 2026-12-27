package scaffold

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"text/template"
	"text/template/parse"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"golang.org/x/mod/semver"
)

const extensionLock = ".kimepop/extensions.lock.json"

type extensionBundle struct {
	Key       string `json:"key"`
	Manifest  []byte `json:"manifest"`
	Signature []byte `json:"signature"`
}
type pinnedExtension struct {
	Disabled bool            `json:"disabled,omitempty"`
	Bundle   extensionBundle `json:"bundle"`
	Hash     string          `json:"sha256"`
	Version  string          `json:"version"`
}
type extensionTest struct {
	Command, Project, Expected string
	Modules                    []string
}
type extensionManifest struct {
	Providers                                    map[string]string
	Types                                        map[string]schema.Field
	Name, Version, Minimum, Maximum, Description string
	Requires                                     map[string]string
	Commands                                     map[string]string
	Fragment                                     json.RawMessage
	Tests                                        []extensionTest
}
type extensions struct {
	inactive  map[string]extensionManifest
	snapshot  [32]byte
	pins      map[string]pinnedExtension
	manifests map[string]extensionManifest
	used      map[string]bool
}

func decodeExtension(raw []byte, out any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if len(raw) > 8<<20 || schema.CheckJSON(raw) != nil || d.Decode(out) != nil {
		return errors.New("invalid extension document")
	}
	return nil
}

func readExtensionFile(file string) ([]byte, error) {
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 8<<20 {
		return nil, errors.New("invalid extension file")
	}
	return os.ReadFile(file)
}

// The trust store is operator configuration. A bundle cannot supply the
// verification key or cause a shell command to run.
func verifyExtension(packet extensionBundle) (extensionManifest, error) {
	var m extensionManifest
	var trust map[string][]byte
	if len(packet.Manifest) > 256<<10 || decodeExtension([]byte(os.Getenv("KIMEPOP_EXTENSION_KEYS")), &trust) != nil || len(trust[packet.Key]) != ed25519.PublicKeySize || !ed25519.Verify(trust[packet.Key], append([]byte("kimepop-extension-v1\x00"), packet.Manifest...), packet.Signature) {
		return m, errors.New("untrusted extension signature")
	}
	if decodeExtension(packet.Manifest, &m) != nil || !pathRE.MatchString(m.Name) || m.Description == "" || len(m.Description) > 1024 || strings.ContainsAny(m.Description, "\r\n") || !semver.IsValid(m.Version) || !semver.IsValid(m.Minimum) || !semver.IsValid(m.Maximum) || semver.Compare("v"+version, m.Minimum) < 0 || semver.Compare("v"+version, m.Maximum) >= 0 {
		return m, errors.New("invalid manifest or incompatible generator")
	}
	if len(m.Fragment) > 0 {
		var obj map[string]json.RawMessage
		if decodeExtension(m.Fragment, &obj) != nil || obj == nil || obj["imports"] != nil || obj["overrides"] != nil || obj["name"] != nil || obj["specVersion"] != nil {
			return m, errors.New("invalid extension fragment")
		}
	}
	for kind, adapter := range m.Providers {
		if providerTypes[kind] == "" || !pathRE.MatchString(adapter) {
			return m, errors.New("invalid extension provider")
		}
	}
	for name, field := range m.Types {
		if !pathRE.MatchString(name) || field.Type == "" || strings.HasPrefix(field.Type, "extension:") {
			return m, errors.New("invalid extension field type")
		}
	}
	if len(m.Commands) == 0 && len(m.Fragment) == 0 && len(m.Types) == 0 && len(m.Providers) == 0 {
		return m, errors.New("empty extension")
	}
	if len(m.Commands) > 32 || len(m.Tests) > 128 {
		return m, errors.New("extension limits exceeded")
	}
	tested := map[string]bool{}
	for _, test := range m.Tests {
		got, err := m.render(test.Command, test.Project, test.Modules)
		if err != nil || got != test.Expected {
			return m, errors.New("extension test failed")
		}
		tested[test.Command] = true
	}
	for command := range m.Commands {
		if !tested[command] {
			return m, errors.New("each extension command needs a passing example")
		}
	}
	return m, nil
}

type limitedText struct{ strings.Builder }

func (b *limitedText) Write(p []byte) (int, error) {
	if len(p) > 1048576-b.Len() {
		return 0, errors.New("extension output limit exceeded")
	}
	return b.Builder.Write(p)
}
func (m extensionManifest) render(name, project string, modules []string) (string, error) {
	source, ok := m.Commands[name]
	if !ok || !pathRE.MatchString(name) {
		return "", errors.New("unknown extension command")
	}
	t, err := template.New(name).Option("missingkey=error").Parse(source)
	if err != nil || len(t.Templates()) != 1 || !simpleOutput(t.Tree.Root, false) {
		return "", errors.New("invalid command template")
	}
	var text limitedText
	if err = t.Execute(&text, struct {
		Project string
		Modules []string
	}{project, modules}); err != nil {
		return "", errors.New("extension rendering failed")
	}
	return text.String(), nil
}

func (e extensions) validate() error {
	// Disabled pins keep their dependencies so reactivation never silently
	// substitutes a different package. Regeneration omits disabled adapter registrations.
	for name, m := range e.inactive {
		for dep, version := range m.Requires {
			if version == "" || e.manifests[dep].Version != version {
				return fmt.Errorf("missing pinned dependency for %s", name)
			}
		}
	}
	visiting, done := map[string]bool{}, map[string]bool{}
	var check func(string) error
	check = func(name string) error {
		if visiting[name] {
			return errors.New("cyclic extension dependencies")
		}
		if done[name] {
			return nil
		}
		visiting[name] = true
		for dep, version := range e.manifests[name].Requires {
			if version == "" || e.manifests[dep].Version != version {
				return fmt.Errorf("missing pinned dependency for %s", name)
			}
			if err := check(dep); err != nil {
				return err
			}
		}
		visiting[name] = false
		done[name] = true
		return nil
	}
	for _, name := range slices.Sorted(maps.Keys(e.manifests)) {
		if err := check(name); err != nil {
			return err
		}
	}
	return nil
}

func loadExtensions(root string) (extensions, error) {
	e := extensions{inactive: map[string]extensionManifest{}, pins: map[string]pinnedExtension{}, manifests: map[string]extensionManifest{}, used: map[string]bool{}}
	dir := filepath.Join(root, ".kimepop")
	if info, err := os.Lstat(dir); os.IsNotExist(err) {
		return e, nil
	} else if err != nil || !info.IsDir() {
		return e, errors.New("unsafe extension directory")
	}
	file := filepath.Join(root, extensionLock)
	if _, err := os.Lstat(file); os.IsNotExist(err) {
		return e, nil
	}
	data, err := readExtensionFile(file)
	if err != nil || decodeExtension(data, &e.pins) != nil || e.pins == nil || len(e.pins) > 64 {
		return e, errors.New("invalid extension lock")
	}
	e.snapshot = sha256.Sum256(data)
	for name, pin := range e.pins {
		m, err := verifyExtension(pin.Bundle)
		if err != nil || name != m.Name || pin.Version != m.Version || pin.Hash != fmt.Sprintf("%x", sha256.Sum256(pin.Bundle.Manifest)) {
			return e, fmt.Errorf("invalid or untrusted extension %s", name)
		}
		if pin.Disabled {
			e.inactive[name] = m
		} else {
			e.manifests[name] = m
		}
	}
	return e, e.validate()
}

// A data upgrade may add an optional scalar to a document fragment. Preserve
// exact JSON values for all prior declarations, including policy and defaults.
// No field conversions, new required inputs, migrations or hooks are inferred.
func additiveFragment(before, after json.RawMessage) bool {
	if bytes.Equal(before, after) {
		return true
	}
	var old, next map[string]json.RawMessage
	if json.Unmarshal(before, &old) != nil || json.Unmarshal(after, &next) != nil || len(old) != len(next) {
		return false
	}
	for key, raw := range old {
		if key != "fields" && !bytes.Equal(raw, next[key]) {
			return false
		}
	}
	var fields, updated map[string]json.RawMessage
	if json.Unmarshal(old["fields"], &fields) != nil || json.Unmarshal(next["fields"], &updated) != nil || len(updated) <= len(fields) || len(updated) > 256 {
		return false
	}
	for name, field := range fields {
		if !bytes.Equal(field, updated[name]) {
			return false
		}
	}
	for name, f := range updated {
		if _, exists := fields[name]; exists {
			continue
		}
		var kind string
		if !nameRE.MatchString(name) || len(name) > 63 || json.Unmarshal(f, &kind) != nil || !slices.Contains([]string{"string", "text", "integer", "boolean"}, kind) {
			return false
		}
	}
	return true
}

// Resolve the proposed pin against authored specs before changing the lock.
// Never replace the user's import or silently create a relational migration.
func (p project) previewExtensionChange(name string, candidate extensions) error {
	previous := p.specs
	p.specs = map[string]schema.Spec{}
	p.modules = map[string]schema.Module{}
	p.extensions = candidate
	if err := p.readModuleSpecs(false, false); err != nil {
		return err
	}
	if len(p.specs) != len(previous) {
		return errors.New("module set changed during extension review")
	}
	for key, spec := range p.specs {
		original, ok := previous[key]
		if !ok {
			return errors.New("module set changed during extension review")
		}
		if reflect.DeepEqual(original, spec) {
			continue
		}
		if original.Storage != "" && original.Storage != "document" || original.ExistingTable != nil {
			return fmt.Errorf("%s requires a storage migration before upgrading %s", key, name)
		}
	}
	return p.resolve()
}

func (p project) extensionCommand(cmd string, args []string, dry bool, out io.Writer) error {
	e := p.extensions
	if cmd == "extension" && len(args) == 2 && args[0] == "upgrade" {
		cmd = "upgrade-extension"
		args = args[1:]
	}
	if cmd == "extension" && len(args) == 2 && (args[0] == "disable" || args[0] == "enable") {
		cmd = "toggle-extension"
	}
	switch cmd {
	case "toggle-extension":
		key := args[1]
		pin, ok := e.pins[key]
		disable := args[0] == "disable"
		if !ok || pin.Disabled == disable || e.used[key] {
			return errors.New("choose an unused extension and a different state")
		}
		if disable {
			e.inactive[key] = e.manifests[key]
			delete(e.manifests, key)
		} else {
			e.manifests[key] = e.inactive[key]
			delete(e.inactive, key)
		}
		pin.Disabled = disable
		e.pins[key] = pin
	case "extension":
		if len(args) == 3 && args[0] == "bind" {
			pack, key := args[1], args[2]
			manifest, ok := e.manifests[pack]
			if !ok || len(manifest.Fragment) == 0 || !nameRE.MatchString(key) || p.specs[key].Name != "" {
				return errors.New("choose a verified fragment and a new module name")
			}
			target := filepath.Join(p.root, "internal", "modules", key)
			if _, err := os.Lstat(target); !os.IsNotExist(err) {
				return errors.New("module directory exists or is unavailable")
			}
			var obj map[string]json.RawMessage
			if err := json.Unmarshal(manifest.Fragment, &obj); err != nil {
				return err
			}
			obj["name"] = pretty(key)
			spec, err := parseSpecWithTypes(pretty(obj), false, e)
			if err != nil {
				return err
			}
			p.specs[key] = spec
			e.used[pack] = true
			if err := p.resolve(); err != nil {
				return err
			}
			files, err := p.render("add-module", key, true, false)
			if err != nil {
				return err
			}
			files["internal/modules/"+key+"/"+p.modules[key].Entity+".spec.json"] = file{data: pretty(map[string]any{"name": key, "imports": []string{"extension:" + pack}}), authored: true}
			return files.apply(p.root, "add-module", options{dry: dry}, out)
		}
		if len(args) == 2 && args[0] == "install" {
			return p.installPackage(args[1], dry, out)
		}
		switch {
		case len(args) == 3 && args[0] == "run":
			text, err := e.manifests[args[1]].render(args[2], p.Name, slices.Sorted(maps.Keys(p.specs)))
			if err != nil {
				return err
			}
			_, err = io.WriteString(out, text)
			return err
		case len(args) == 1 && args[0] == "test":
			fmt.Fprintln(out, "PASS verified extension signatures, dependencies and examples", len(e.pins))
			return nil
		case len(args) == 1 && args[0] == "docs":
			for _, k := range slices.Sorted(maps.Keys(e.manifests)) {
				m := e.manifests[k]
				fmt.Fprintf(out, "## %s %s\n\n%s\n\n", m.Name, m.Version, m.Description)
				for _, command := range slices.Sorted(maps.Keys(m.Commands)) {
					fmt.Fprintf(out, "- kimepop-go extension run %s %s\n", m.Name, command)
				}
			}
			return nil
		default:
			return errors.New("expected extension test, docs, bind, enable, disable, upgrade or run NAME COMMAND")
		}
	case "add", "upgrade-extension":
		raw, err := readExtensionFile(args[0])
		if err != nil {
			return err
		}
		var packet extensionBundle
		if err = decodeExtension(raw, &packet); err != nil {
			return err
		}
		m, err := verifyExtension(packet)
		if err != nil {
			return err
		}
		if cmd == "upgrade-extension" {
			previous, ok := e.pins[m.Name]
			old := e.manifests[m.Name]
			if !ok || previous.Disabled || packet.Key != previous.Bundle.Key || semver.Compare(m.Version, previous.Version) <= 0 ||
				!reflect.DeepEqual(old.Types, m.Types) || !maps.Equal(old.Providers, m.Providers) || !maps.Equal(old.Requires, m.Requires) || !additiveFragment(old.Fragment, m.Fragment) {
				return errors.New("upgrade needs a newer release from the same publisher with compatible optional fields and unchanged dependencies and capabilities")
			}
			for command := range old.Commands {
				if _, exists := m.Commands[command]; !exists {
					return errors.New("upgrade removed an existing command")
				}
			}
			fmt.Fprintf(out, "%s %s → %s\n", m.Name, previous.Version, m.Version)
		} else if _, ok := e.pins[m.Name]; ok || len(e.pins) >= 64 {
			return errors.New("extension already installed or registry full")
		}
		e.pins[m.Name] = pinnedExtension{Bundle: packet, Hash: fmt.Sprintf("%x", sha256.Sum256(packet.Manifest)), Version: m.Version}
		e.manifests[m.Name] = m
	case "remove":
		name := args[0]
		if _, ok := e.pins[name]; !ok || e.used[name] {
			return errors.New("unknown or referenced extension")
		}
		delete(e.manifests, name)
		delete(e.inactive, name)
		delete(e.pins, name)
	}
	if err := e.validate(); err != nil {
		return err
	}
	if cmd == "upgrade-extension" {
		if err := p.previewExtensionChange("extension", e); err != nil {
			return err
		}
	}
	data := pretty(e.pins)
	if len(data) > 8<<20 {
		return errors.New("extension lock too large")
	}
	if dry {
		fmt.Fprintln(out, "would update", extensionLock)
		return nil
	}
	root, err := os.OpenRoot(p.root)
	if err != nil {
		return err
	}
	defer root.Close()
	if err := root.MkdirAll(".kimepop", 0755); err != nil {
		return err
	}
	const guard = ".kimepop/extensions.update"
	lock, err := root.OpenFile(guard, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return errors.New("extension update already in progress")
	}
	defer root.Remove(guard)
	if err = lock.Close(); err != nil {
		return err
	}
	var snapshot [32]byte
	if raw, err := root.ReadFile(extensionLock); err == nil {
		snapshot = sha256.Sum256(raw)
	} else if !os.IsNotExist(err) {
		return err
	}
	if snapshot != e.snapshot {
		return errors.New("extension lock changed, retry after reviewing the new lock")
	}
	return replaceSource(root, extensionLock, 0644, data)
}

// A template can emit literal text, the public project name and a single
// level of module iteration. No functions, recursion or nested expansion.
func simpleOutput(list *parse.ListNode, inside bool) bool {
	if list == nil {
		return true
	}
	for _, node := range list.Nodes {
		switch n := node.(type) {
		case *parse.TextNode:
		case *parse.ActionNode:
			if (!inside && n.Pipe.String() != ".Project") || (inside && n.Pipe.String() != ".") {
				return false
			}
		case *parse.RangeNode:
			if inside || n.Pipe.String() != ".Modules" || !simpleOutput(n.List, true) || n.ElseList != nil {
				return false
			}
		default:
			return false
		}
	}
	return true
}
