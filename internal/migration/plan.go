// Package migration manages additive document-schema changes. Plan files
// describe the requested change. Only compiler output can supply executable SQL.
package migration

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

type Project struct {
	maintenance        *maintenanceReview
	restorePath        string
	tenantReview       *tenantReview
	receiptReview      string
	receiptScope       string
	Root, Name, Driver string
	Enterprise         bool
	Modules            []app.Module
}
type layout struct {
	Project    string            `json:"project"`
	Driver     string            `json:"driver"`
	Enterprise bool              `json:"enterprise"`
	Fields     map[string]string `json:"fields"`
	Statements []string          `json:"statements"`
	Bases      map[string]string `json:"bases,omitempty"`
	Require    map[string]string `json:"require,omitempty"`
}
type revision struct {
	Version int    `json:"version"`
	Name    string `json:"name"`
	Parent  string `json:"parent"`
	Schema  layout `json:"schema"`
	hash    string
}

var slug = regexp.MustCompile("^[a-z][a-z0-9-]{0,63}$")

func digest(data []byte) string     { return fmt.Sprintf("%x", sha256.Sum256(data)) }
func (v revision) filename() string { return fmt.Sprintf("%06d-%s.json", v.Version, v.Name) }
func (v revision) encode() ([]byte, error) {
	raw, err := json.MarshalIndent(v, "", "  ")
	return append(raw, '\n'), err
}
func (p Project) plan(ctx context.Context) (layout, error) {
	if p.document() {
		return p.documentPlan()
	}
	if p.Driver != "postgres" && p.Driver != "sqlite" {
		return layout{}, fmt.Errorf("unsupported migration driver")
	}
	sql, err := store.SchemaSQL(ctx, p.Modules, p.Driver == "postgres", p.Enterprise)
	if err != nil {
		return layout{}, err
	}
	fields, err := store.FieldSignatures(p.Modules)
	if err != nil {
		return layout{}, err
	}
	slices.Sort(sql)
	bases, err := baseSignatures(p.Modules)
	return layout{p.Name, p.Driver, p.Enterprise, fields, slices.Compact(sql), bases, nil}, err
}
func difference(before, after layout) ([]string, error) {
	if before.Project != "" && (before.Project != after.Project || before.Enterprise != after.Enterprise || before.Driver != after.Driver) {
		return nil, fmt.Errorf("migration profile mismatch")
	}
	var diff []string
	for _, name := range slices.Sorted(maps.Keys(before.Fields)) {
		signature := before.Fields[name]
		if signature != after.Fields[name] && signature != "" && after.Require[name] == signature && after.Fields[name] != "" {
			diff = append(diff, "require "+name)
			continue
		}
		if signature != after.Fields[name] {
			return nil, fmt.Errorf("destructive or incompatible field change %s requires a reviewed data migration", name)
		}
	}
	for _, name := range slices.Sorted(maps.Keys(after.Fields)) {
		if _, ok := before.Fields[name]; !ok {
			diff = append(diff, "add "+name)
		}
	}
	for _, stmt := range before.Statements {
		if _, exists := slices.BinarySearch(after.Statements, stmt); !exists {
			return nil, fmt.Errorf("removing a database object requires a reviewed migration")
		}
	}
	for _, stmt := range after.Statements {
		if _, exists := slices.BinarySearch(before.Statements, stmt); !exists {
			diff = append(diff, stmt+";")
		}
	}
	return diff, nil
}

func readHistory(root *os.Root) ([]revision, error) {
	entries, err := fs.ReadDir(root.FS(), "migrations")
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var history []revision
	parent := ""
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		if !entry.Type().IsRegular() {
			return nil, fmt.Errorf("migration must be a regular file")
		}
		raw, err := root.ReadFile("migrations/" + entry.Name())
		if err != nil {
			return nil, err
		}
		var v revision
		if json.Unmarshal(raw, &v) != nil || v.Version != len(history)+1 || v.Parent != parent || !slug.MatchString(v.Name) || v.filename() != entry.Name() {
			return nil, fmt.Errorf("invalid migration chain at %s", entry.Name())
		}
		canonical, err := v.encode()
		if err != nil || string(raw) != string(canonical) {
			return nil, fmt.Errorf("noncanonical migration %s", entry.Name())
		}
		v.hash = digest(raw)
		parent = v.hash
		if len(history) > 0 {
			if _, err := difference(history[len(history)-1].Schema, v.Schema); err != nil {
				return nil, err
			}
		}
		history = append(history, v)
	}
	return history, nil
}

func (p Project) Run(ctx context.Context, args []string, dry bool, out io.Writer) error {
	return p.run(ctx, args, dry, out, false)
}

func (p Project) run(ctx context.Context, args []string, dry bool, out io.Writer, structured bool) error {
	if len(args) < 1 || len(args) > 2 || (args[0] == "create" || args[0] == "backfill" || args[0] == "repair") != (len(args) == 2) {
		return fmt.Errorf("expected migrate diff|check|create NAME|plan|apply|status|verify|rollback-plan|rollback-check|rollback")
	}
	root, err := os.OpenRoot(p.Root)
	if err != nil {
		return err
	}
	defer root.Close()
	history, err := readHistory(root)
	if err != nil {
		return err
	}
	current, err := p.plan(ctx)
	if err != nil {
		return err
	}
	var last revision
	if len(history) > 0 {
		last = history[len(history)-1]
	}
	p.withDeadlineTables(&current, last.Schema)
	// Compare the exact optional or untracked predecessor. Keep old
	// manifests byte-for-byte stable when no field changes.
	for _, m := range p.Modules {
		for name, f := range m.Fields {
			key := m.Key + "." + name
			prior := last.Schema.Fields[key]
			if prior == "" || prior == current.Fields[key] || f.InputOnly {
				continue
			}
			if base := current.Bases[key]; base != "" {
				old := last.Schema.Bases[key]
				if old == "" {
					old = oldBase(root, m, name, prior)
				}
				if old == base || approvedPatternChange(m, name, old) {
					if current.Require == nil {
						current.Require = map[string]string{}
					}
					current.Require[key] = prior
					continue
				}
			}
			// Only a plain sequence with the identical series may acquire tracking.
			if tracksNumbers(f.Numbering) {
				f = plainSequence(f)
			} else if f.Required {
				f.Required = false
			} else {
				continue
			}
			clone := m
			clone.Fields = map[string]schema.Field{name: f}
			signatures, err := store.FieldSignatures([]app.Module{clone})
			if err != nil {
				return err
			}
			if signatures[key] == prior {
				if current.Require == nil {
					current.Require = map[string]string{}
				}
				current.Require[key] = prior
			}
		}
	}
	diff, err := difference(last.Schema, current)
	if err != nil {
		return err
	}
	switch args[0] {
	case "diff":
		if structured {
			return p.describeDiff(last, diff, out)
		}
		for _, line := range diff {
			fmt.Fprintln(out, line)
		}
		return nil
	case "create":
		if !slug.MatchString(args[1]) || len(diff) == 0 {
			return fmt.Errorf("expected a new change and a lowercase migration name")
		}
		v := revision{Version: len(history) + 1, Name: args[1], Parent: last.hash, Schema: current}
		raw, err := v.encode()
		if err != nil {
			return err
		}
		if err := reviewedRevision(digest(raw)); err != nil {
			return err
		}
		path := "migrations/" + v.filename()
		fmt.Fprintln(out, path, digest(raw))
		if dry {
			return nil
		}
		if err = root.MkdirAll("migrations", 0755); err != nil {
			return err
		}
		return publishRevision(root, path, v, raw)
	case "check":
		if p.document() {
			return p.executeDocument(ctx, history, "check", out)
		}
		return p.execute(ctx, history, args, out)
	case "rollback-check", "tenant-provision", "tenant-export", "tenant-import", "receipts", "prune-receipts", "rollback-plan", "inspect", "maintain", "repair", "plan", "backup", "backfill", "apply", "status", "verify", "rollback":
	default:
		return fmt.Errorf("unknown migration command")
	}
	if args[0] == "apply" || args[0] == "rollback" {
		if err := reviewedRevision(last.hash); err != nil {
			return err
		}
	}
	if p.document() && (args[0] == "receipts" || args[0] == "prune-receipts") &&
		(p.Driver == "mysql" || p.Driver == "mongodb") {
		if len(history) > 0 && len(diff) > 0 {
			return fmt.Errorf("untracked changes, run migrate diff and create")
		}
		if dry {
			return nil
		}
		return p.executeDocument(ctx, history, args[0], out)
	}
	// Preserve installation and inspection of projects created before
	// revision files were supported. Never silently adopt a versioned store.
	if p.document() && len(history) == 0 {
		switch args[0] {
		case "plan":
			return nil
		case "apply", "verify", "status":
			if dry {
				return nil
			}
			return p.executeDocument(ctx, nil, "unversioned", out)
		}
	}
	if len(history) == 0 || len(diff) > 0 {
		return fmt.Errorf("untracked changes, run migrate diff and create")
	}
	if p.document() {
		switch args[0] {
		case "status", "verify", "apply", "rollback", "rollback-check":
			if !dry {
				return p.executeDocument(ctx, history, args[0], out)
			}
			if args[0] == "rollback" {
				steps, err := documentUndo(history)
				if err != nil {
					return err
				}
				for _, step := range steps {
					fmt.Fprintln(out, step)
				}
				return nil
			}
		case "rollback-plan":
			fmt.Fprintln(out, "Pause writes and preserve a verified backup before changing", last.filename(), last.hash)
			if steps, err := documentUndo(history); err == nil {
				for _, step := range steps {
					fmt.Fprintln(out, step)
				}
				fmt.Fprintln(out, "Rollback refuses populated additions. Restore the matching source before restarting.")
			} else {
				fmt.Fprintln(out, "Use the previous source and a reviewed snapshot in a separate database. Reconcile later writes.")
			}
			return nil
		case "plan":
		default:
			return fmt.Errorf("unsupported document migration operation")
		}
	}
	if args[0] == "rollback-plan" {
		fmt.Fprintln(out, "Stop writes and preserve a verified snapshot before changing", last.filename(), last.hash)
		if steps, e := rollbackPlan(history); e == nil {
			fmt.Fprintln(out, "Use migrate rollback after migrate rollback-check for these reversible changes")
			printRollback(out, history, steps)
		} else {
			fmt.Fprintln(out, "Use a reviewed restore of the pre-migration snapshot into an isolated database. Reconcile writes since the snapshot.")
		}
		if len(history) > 1 {
			prev := history[len(history)-2]
			fmt.Fprintln(out, "Use matching source for", prev.filename(), prev.hash, "and run migrate verify before restoring traffic.")
		}
		return nil
	}
	if args[0] == "plan" || dry {
		if args[0] == "rollback" {
			drops, err := rollbackPlan(history)
			if err != nil {
				return err
			}
			printRollback(out, history, drops)
			return nil
		}
		var before layout
		for _, v := range history {
			changes, err := difference(before, v.Schema)
			if err != nil {
				return err
			}
			fmt.Fprintln(out, v.filename(), v.hash)
			for _, line := range changes {
				fmt.Fprintln(out, line)
			}
			before = v.Schema
		}
		return nil
	}
	return p.execute(ctx, history, args, out)
}

func FromModules(root, name, driver string, enterprise bool, modules map[string]schema.Module) Project {
	p := Project{Root: root, Name: name, Driver: driver, Enterprise: enterprise}
	for _, k := range slices.Sorted(maps.Keys(modules)) {
		p.Modules = append(p.Modules, app.Module{Module: modules[k]})
	}
	return p
}

// Serialize publication even when competing writers choose different slugs.
// Readers only see complete, canonical manifests. An interrupted staging file
// blocks a second writer until an operator has checked the original attempt.
func publishRevision(root *os.Root, path string, next revision, raw []byte) error {
	const stage = "migrations/.creating"
	f, err := root.OpenFile(stage, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return fmt.Errorf("cannot stage revision, check for an interrupted migration writer: %w", err)
	}
	defer root.Remove(stage)
	if _, err = f.Write(raw); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	history, err := readHistory(root)
	if err != nil {
		return err
	}
	if next.Version != len(history)+1 || len(history) > 0 && history[len(history)-1].hash != next.Parent {
		return fmt.Errorf("migration history changed since review")
	}
	return root.Link(stage, path)
}
