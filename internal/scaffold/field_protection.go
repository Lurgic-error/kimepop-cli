package scaffold

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/token"
	"os"
	"strings"
)

// Module-only generation leaves the managed application code in place.
// Check classified or conditional fields only when the spec uses them.
// Unrelated runtime features and authored extensions are outside this check.
func (p project) checkFieldProtection() error {
	var classified, conditional bool
	for _, m := range p.modules {
		for _, f := range m.Fields {
			classified = classified || f.Classification != ""
			conditional = conditional || len(f.RequiredWhen)+len(f.VisibleWhen)+len(f.MutableWhen) > 0
		}
	}
	if conditional {
		if err := checkFieldRuntime(p.root, "conditional fields", []fieldRuntimeCheck{
			{"internal/application/fields.go", map[string][]string{
				"public":        {"!f.Visible(r)", "delete(out, k)"},
				"validateRules": {"!f.Mutable(previous) || !f.Mutable(current)", "return invalidField(name,"},
			}},
			{"internal/application/write.go", map[string][]string{
				"validate": {"f.Required = f.RequiredFor(r)", "f.Validate(r[k])"},
				"write":    {"validateRules(m, previous, r)"},
			}},
			{"internal/schema/advanced.go", map[string][]string{
				"Visible":     {"return matches(f.VisibleWhen, r)"},
				"Mutable":     {"return matches(f.MutableWhen, r)"},
				"RequiredFor": {"matches(f.RequiredWhen, r)"},
			}},
		}); err != nil {
			return err
		}
	}
	if classified {
		return checkClassifiedRuntime(p.root)
	}
	return nil
}

func checkClassifiedRuntime(dir string) error {
	return checkFieldRuntime(dir, "restricted fields", []fieldRuntimeCheck{
		{"internal/application/write.go", map[string][]string{
			"write": {`if f.Classification != "" && (f.WritePermission == "" || !slices.Contains(a.grants, f.WritePermission)) { return nil, forbidden }`},
		}},
		{"internal/application/access.go", map[string][]string{
			"presentation": {"out := public(m, row, list)", `if f.ReadPermission != "" && slices.Contains(grants, f.ReadPermission) { out[key] = row[key] }`, `if len(v) > 4 {`},
		}},
		{"internal/application/read.go", map[string][]string{
			"read":    {"return presentation(m, r, false, req.Grants)"},
			"collect": {"results = append(results, presentation(m, row, true, w.grants))"},
		}},
		{"internal/application/fields.go", map[string][]string{
			"secretField": {"m.Fields[k].Protected()"},
			"public":      {"if secretField(m, k) ||", "delete(out, k)"},
		}},
		{"internal/schema/content.go", map[string][]string{
			"Protected": {`|| f.Classification != ""`},
		}},
	})
}

type fieldRuntimeCheck struct {
	path   string
	checks map[string][]string
}

func checkFieldRuntime(dir, feature string, checks []fieldRuntimeCheck) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	for _, file := range checks {
		upgrade := fmt.Errorf("cannot verify %s in %s. Review kimepop-go upgrade --dry-run and upgrade the runtime before generating", feature, file.path)
		info, err := root.Lstat(file.path)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
			return upgrade
		}
		body, err := root.ReadFile(file.path)
		if err != nil || !hasFieldChecks(body, file.checks) {
			return upgrade
		}
	}
	return nil
}

// Ignore comments, line endings and unrelated statements. Only checks in the
// expected managed functions can satisfy the compatibility requirement.
func hasFieldChecks(source []byte, checks map[string][]string) bool {
	set := token.NewFileSet()
	file, err := parser.ParseFile(set, "", source, parser.SkipObjectResolution)
	if err != nil {
		return false
	}
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || checks[fn.Name.Name] == nil || fn.Body == nil {
			continue
		}
		var body bytes.Buffer
		if format.Node(&body, set, fn.Body) != nil {
			return false
		}
		text := strings.Join(strings.Fields(body.String()), " ")
		for _, check := range checks[fn.Name.Name] {
			if !strings.Contains(text, check) {
				return false
			}
		}
		delete(checks, fn.Name.Name)
	}
	return len(checks) == 0
}
