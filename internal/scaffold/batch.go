package scaffold

import (
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// BatchModule is the parsed, data-only subset of add-module accepted by the
// project designer. Never forward arbitrary flags, source paths or shell text.
type BatchModule struct {
	Name, Domain, Fields, Statuses, Singular, Plural string
	FieldOptions, ModuleOptions                      string
	Files                                            bool
}

// DeclaredFields reads only the data declarations used by service generation.
// The designer uses the same parser to check delivery contracts before writing files.
func (m BatchModule) DeclaredFields() (map[string]schema.Field, error) {
	fields, _, err := parseFields(m.Fields)
	if err == nil && m.FieldOptions != "" {
		err = applyFieldOptions(fields, m.FieldOptions)
	}
	return fields, err
}

// CreateService is for a new, isolated owner. Validate the complete graph,
// then render once. plan.apply("create-project") requires an absent destination
// and records ownership in exactly the same way as individual commands.
func CreateService(parent, name, database string, enterprise bool, modules []BatchModule) error {
	if !pathRE.MatchString(name) || !validDatabase(database, enterprise) {
		return errors.New("invalid service name or database")
	}
	p := project{
		root:    filepath.Join(parent, name),
		config:  config{Name: name, Database: database, Enterprise: enterprise},
		pending: map[string]bool{}, modules: map[string]schema.Module{}, specs: map[string]schema.Spec{},
	}
	seen := map[string]bool{}
	for _, m := range modules {
		key := strings.ToLower(m.Name)
		if seen[key] {
			return errors.New("duplicate module name")
		}
		seen[key] = true
		cmd := "add-module"
		pos := []string{m.Name}
		if len(m.Name) > 127 || !moduleRE.MatchString(m.Name) || (m.Singular != "" && !nameRE.MatchString(m.Singular)) {
			return fmt.Errorf("invalid module path")
		}
		if last := strings.LastIndexByte(m.Name, '/'); last >= 0 {
			pos = []string{m.Name[:last], m.Name[last+1:]}
			cmd = "add-sub-module"
		}
		o := options{
			domain: m.Domain, fields: m.Fields, one: m.Singular, many: m.Plural, files: m.Files, statuses: m.Statuses,
			fieldOptions: m.FieldOptions, moduleOptions: m.ModuleOptions,
			explicit: map[string]bool{"singular": m.Singular != "", "plural": m.Plural != "", "field-options": m.FieldOptions != "", "module-options": m.ModuleOptions != ""},
		}
		if err := p.defineModule(cmd, pos, o); err != nil {
			return err
		}
		p.pending[m.Name] = true
	}
	if err := p.resolve(); err != nil {
		return err
	}
	files, err := p.render("create-project", "", false, false)
	if err != nil {
		return err
	}
	return files.apply(p.root, "create-project", options{}, io.Discard)
}
