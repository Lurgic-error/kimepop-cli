package migration

import (
	"context"
	"encoding/json"
	"io"
	"regexp"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

// DiffJSON describes the same locally compiled operations as migrate diff.
// It never opens a database. Its output is for display, never an input to apply.
func (p Project) DiffJSON(ctx context.Context, out io.Writer) error {
	return p.run(ctx, []string{"diff"}, true, out, true)
}

type reviewColumn struct {
	Name      string `json:"name"`
	Direction string `json:"direction,omitempty"`
}

type reviewOperation struct {
	SQL        string         `json:"sql"`
	Operation  string         `json:"operation"`
	Module     string         `json:"module,omitempty"`
	Table      string         `json:"table,omitempty"`
	Object     string         `json:"object,omitempty"`
	Expression string         `json:"expression,omitempty"`
	Predicate  string         `json:"predicate,omitempty"`
	Unique     bool           `json:"unique"`
	Fields     []reviewColumn `json:"fields,omitempty"`
	Origin     string         `json:"origin"`
	DependsOn  []string       `json:"dependsOn,omitempty"`
}

type diffReport struct {
	Service    string            `json:"service"`
	Driver     string            `json:"driver"`
	SourceOnly bool              `json:"sourceOnly"`
	Baseline   string            `json:"baseline,omitempty"`
	Operations []reviewOperation `json:"operations"`
}

var (
	indexSQL    = regexp.MustCompile("^CREATE (UNIQUE )?INDEX IF NOT EXISTS ([a-zA-Z0-9_]+) ON ([a-zA-Z0-9_]+)(?: USING [a-z]+)? *[(](.+)[)]$")
	tableSQL    = regexp.MustCompile("^CREATE TABLE IF NOT EXISTS ([a-zA-Z0-9_]+)")
	ownerClause = regexp.MustCompile("^module = '([A-Za-z0-9_/]+)'")
	valueExpr   = regexp.MustCompile("(?:data -> '([A-Za-z0-9_]+)'[)])? *->> '([A-Za-z0-9_]+)'[)]* *(ASC|DESC)?")
)

func (p Project) describeDiff(last revision, statements []string, out io.Writer) error {
	report := diffReport{Service: p.Name, Driver: p.Driver, SourceOnly: true, Operations: make([]reviewOperation, 0, len(statements))}
	if last.Version != 0 {
		report.Baseline = last.filename()
	}
	modules := make(map[string]app.Module, len(p.Modules))
	for _, m := range p.Modules {
		modules[m.Key] = m
	}
	for _, original := range statements {
		item := reviewOperation{SQL: original, Origin: "generated", Operation: "Storage change"}
		if verb, rest, ok := strings.Cut(original, " "); ok && (verb == "add" || verb == "require") {
			key, field, _ := strings.Cut(strings.TrimPrefix(rest, "module:"), ".")
			item.Module = key
			item.Operation = "Add module"
			item.Origin = "declared"
			if field != "" {
				item.Operation = "Add field"
				if verb == "require" {
					item.Operation = "Update constraint"
				}
				item.Fields = []reviewColumn{{Name: field}}
				if f, found := modules[key].Fields[field]; found && f.Type == "ref" && f.To != "" {
					item.DependsOn = []string{f.To}
				}
			}
		} else {
			base, predicate, _ := strings.Cut(strings.TrimSuffix(original, ";"), " WHERE ")
			if m := indexSQL.FindStringSubmatch(base); m != nil {
				item.Operation = "Create index"
				item.Unique = m[1] != ""
				item.Object, item.Table, item.Expression, item.Predicate = m[2], m[3], m[4], predicate
				item.DependsOn = []string{item.Table}
				if owner := ownerClause.FindStringSubmatch(predicate); owner != nil {
					item.Module = owner[1]
				}
				for _, part := range valueExpr.FindAllStringSubmatch(item.Expression, -1) {
					field, dir := part[2], part[3]
					if dir == "" && !strings.Contains(base, " USING gin ") {
						dir = "ASC"
					}
					if part[1] != "" {
						field = part[1] + "." + field
					}
					item.Fields = append(item.Fields, reviewColumn{Name: field, Direction: dir})
				}
				if m, ok := modules[item.Module]; ok && declared(m, item) {
					item.Origin = "declared"
				}
			} else if m := tableSQL.FindStringSubmatch(base); m != nil {
				item.Operation, item.Table = "Create table", m[1]
			}
		}
		report.Operations = append(report.Operations, item)
	}
	return json.NewEncoder(out).Encode(report)
}

func declared(m app.Module, item reviewOperation) bool {
	if len(item.Fields) == 1 {
		f := m.Fields[item.Fields[0].Name]
		if f.Index || f.Unique {
			return true
		}
	}
	for _, index := range m.Indexes {
		columns := index.Columns()
		if len(columns) == 0 || len(columns) != len(item.Fields) || item.Unique != index.Options.Unique {
			continue
		}
		match := true
		for i, name := range columns {
			if item.Fields[i].Name != name || (item.Fields[i].Direction == "DESC") != (index.Fields[name] < 0) {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}
