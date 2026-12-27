package scaffold

import (
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/mod/semver"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Migrate the data declarations in memory only. Node controllers, barrels,
// policies and source specs are never executed or edited.
func (p *project) migrateDeclarations(root string, out io.Writer) error {
	var state projectState
	file := filepath.Join(root, stateFile)
	if raw, err := os.ReadFile(file); err == nil {
		if err := json.Unmarshal(raw, &state); err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	legacy := semver.Compare("v"+state.Version, "v3.1.0") < 0
	entities := map[string]string{}
	for key, s := range p.specs {
		if !nameRE.MatchString(s.Name) || s.Singular != "" && !pathRE.MatchString(s.Singular) || s.Plural != "" && !pathRE.MatchString(s.Plural) {
			return fmt.Errorf("invalid imported module name %s", key)
		}
		entity, _, _ := names(s.Name, s.Singular, s.Plural)
		if other := entities[entity]; other != "" {
			return fmt.Errorf("ambiguous reference %s in %s and %s", entity, other, key)
		}
		entities[entity] = key
	}
	for _, key := range slices.Sorted(maps.Keys(p.pending)) {
		s := p.specs[key]
		entity, plural, _ := names(s.Name, s.Singular, s.Plural)
		if legacy && len(s.Statuses) > 0 && slices.Equal(s.Actions, strings.Fields("find list create update archive restore delete")) {
			fn := "change" + strings.ToUpper(entity[:1]) + entity[1:] + "Status.js"
			authored := false
			for _, layer := range []string{"controllers", "use-cases"} {
				if _, err := os.Lstat(filepath.Join(root, "src", "modules", key, layer, fn)); err == nil {
					authored = true
				} else if !os.IsNotExist(err) {
					return err
				}
			}
			if !authored {
				s.Actions = append(s.Actions, "changeStatus")
				p.reviewStatusGrants(out, s, entity, true)
			}
		}
		for _, k := range slices.Sorted(maps.Keys(s.Fields)) {
			f := s.Fields[k]
			if f.Type != "objectId" || f.Ref == "" {
				continue
			}
			to := entities[f.Ref]
			if _, ok := p.specs[f.Ref]; ok {
				to = f.Ref
			}
			if to == "" {
				continue
			}
			f.Type, f.To, f.Ref = "ref", to, ""
			s.Fields[k] = f
			fmt.Fprintf(out, "Convert existing ObjectId values in %s.%s to %s IDs before loading data.\n", key, k, to)
		}
		if parent := path.Dir(key); parent != "." {
			base, ok := p.specs[parent]
			if !ok {
				return fmt.Errorf("missing parent %s", parent)
			}
			field, _, _ := names(base.Name, base.Singular, base.Plural)
			if s.Fields == nil {
				s.Fields = map[string]schema.Field{}
			}
			f, exists := s.Fields[field]
			if !exists || f.Type == "string" || f.Type == "ref" && f.To == parent {
				if !exists {
					f.Index = true
				}
				if !exists || p.Enterprise && !f.Required {
					fmt.Fprintf(out, "Review and backfill %s.%s before enforcing required parent IDs.\n", key, field)
				}
				if f.Type == "string" && slices.Equal(s.Display, []string{field}) {
					s.Display = nil
				}
				f.Type, f.To, f.Parent = "ref", parent, true
				if p.Enterprise {
					f.Required = true
				}
				s.Fields[field] = f
				if legacy && s.BasePath == path.Base(key) {
					s.BasePath = plural
				}
			}
		}
		p.specs[key] = s
	}
	return nil
}

func (p project) reviewStatusGrants(out io.Writer, s schema.Spec, entity string, importing bool) {
	grant := func(op string) string {
		if g := s.Permissions[op]; g != "" {
			return g
		}
		return entity + ":" + op
	}
	update, status := grant("update"), grant("changeStatus")
	if importing {
		fmt.Fprintf(out, "Review grants for %s before deployment.\n", status)
	}
	var roles []struct {
		Name        string
		Permissions []string
	}
	// The importer validates the complete role seed after resolving all modules.
	if json.Unmarshal(p.seed, &roles) != nil {
		return
	}
	for _, role := range roles {
		if identity.Allows(role.Permissions, update) && !identity.Allows(role.Permissions, status) {
			fmt.Fprintf(out, "roles/seed/roles.json: role %q grants %s but not %s\n", role.Name, update, status)
		}
	}
}
