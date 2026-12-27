package scaffold

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func initialize(cwd, name string, o options, out io.Writer) error {
	if name == "" {
		name = filepath.Base(cwd)
	}
	if o.db == "postgresql" {
		o.db = "postgres"
	}
	if !pathRE.MatchString(name) || !validDatabase(o.db, o.enterprise) {
		return fmt.Errorf("invalid project name or database")
	}
	p := project{root: cwd, config: config{Name: name, Database: o.db, Enterprise: o.enterprise}}
	files, err := p.render("create-project", "", false, false)
	if err != nil {
		return err
	}
	for path := range files {
		if path == "README.md" || path == "AGENTS.md" || path == ".gitignore" {
			continue
		}
		if _, err := os.Lstat(filepath.Join(cwd, path)); !os.IsNotExist(err) {
			return fmt.Errorf("init would replace %s", path)
		}
	}
	if _, err := os.Lstat(filepath.Join(cwd, stateFile)); !os.IsNotExist(err) {
		return fmt.Errorf("project already initialized")
	}
	return files.apply(cwd, "init", o, out)
}

func metadata(args []string, out io.Writer) error {
	switch args[0] {
	case "handbook":
		return handbook(args[1:], out)
	case "field-types":
		if len(args) != 1 {
			break
		}
		var help strings.Builder
		fmt.Fprintf(&help, "%d field types\n", len(types))
		for row := range slices.Chunk(types, 6) {
			fmt.Fprintln(&help, strings.Join(row, "  "))
		}
		_, err := fmt.Fprint(out, help.String(), `
Use ! for required fields and [] for arrays.
  --fields 'title:string!,state:enum(open,closed),lines:object(sku:string!,price:money(18,2))[]'
  --fields 'rate:percentage(5,2),mass:quantity(9,3),value:decimal(12,2)'
  --fields 'author:ref(user),source:polymorphicRef(product,supplier),external:objectId'
  --statuses 'draft,approved,cancelled' --fields 'serial:sequence(gapless,reserveUntil:approved,voidOn:cancelled)'
The server assigns sequences. A reservation is issued at reserveUntil and voided at voidOn.
Secret and encrypted fields are write-only.
`)
		return err
	case "version":
		if len(args) == 1 {
			return json.NewEncoder(out).Encode(object{"version": version, "go": runtime.Version(), "os": runtime.GOOS, "arch": runtime.GOARCH})
		}
	case "spec-schema":
		if len(args) == 1 {
			return json.NewEncoder(out).Encode(editorSchema())
		}
	case "completion":
		if len(args) != 2 {
			break
		}
		const commands = "gui init new create-project m add-module add-sub-module add-iam workspace workspace-status " +
			"import-node generate g build-design source-history recover-source doctor upgrade validate lint fmt " +
			"inspect routes graph diff plan workflow permissions privacy migrate migrate-fields backfill-numbers indexes " +
			"archive api-key api-diff oidc-profile tenant-operation test verify benchmark build package docs serve dev seed " +
			"add remove extension backup restore sdk testkit contract release deploy rollback spec-diff spec-migrate " +
			"fixtures field-types handbook spec-schema completion version help"
		switch args[1] {
		case "bash":
			fmt.Fprintf(out, "complete -W '%s' kimepop-go\n", commands)
		case "zsh":
			fmt.Fprintf(out, "#compdef kimepop-go\n_arguments '1:command:(%s)'\n", commands)
		case "fish":
			fmt.Fprintf(out, "complete -c kimepop-go -f -n '__fish_use_subcommand' -a '%s'\n", commands)
		default:
			return fmt.Errorf("expected bash, zsh or fish")
		}
		return nil
	}
	return fmt.Errorf("invalid arguments for %s", args[0])
}

// Derive the editor vocabulary from the actual JSON tags. Semantic rules
// including references, action permissions and formulas stay in the compiler.
func editorSchema() object {
	defs := object{}
	var describe func(reflect.Type) object
	describe = func(t reflect.Type) object {
		if t == reflect.TypeFor[schema.Strings]() {
			return object{"oneOf": []object{{"type": "string"}, {"type": "array", "items": object{"type": "string"}}}}
		}
		if t == reflect.TypeFor[schema.IndexDirection]() {
			return object{"enum": []any{1, -1, "text"}}
		}
		switch t.Kind() {
		case reflect.Pointer:
			return describe(t.Elem())
		case reflect.Struct:
			name := t.Name()
			ref := object{"$ref": "#/$defs/" + name}
			if name != "" && defs[name] != nil {
				return ref
			}
			properties := object{}
			doc := object{"type": "object", "properties": properties, "additionalProperties": false}
			if name != "" {
				defs[name] = doc
			}
			for i := range t.NumField() {
				f := t.Field(i)
				key, _, _ := strings.Cut(f.Tag.Get("json"), ",")
				if !f.IsExported() || key == "-" {
					continue
				}
				if key == "" {
					key = f.Name
				}
				properties[key] = describe(f.Type)
			}
			if name == "Field" {
				properties["min"] = object{"type": []string{"string", "number"}}
				properties["max"] = object{"type": []string{"string", "number"}}
			}
			if name != "" {
				return ref
			}
			return doc
		case reflect.Map:
			return object{"type": "object", "additionalProperties": describe(t.Elem())}
		case reflect.Slice:
			return object{"type": "array", "items": describe(t.Elem())}
		case reflect.String:
			return object{"type": "string"}
		case reflect.Bool:
			return object{"type": "boolean"}
		case reflect.Int, reflect.Int64, reflect.Uint, reflect.Uint64:
			return object{"type": "integer"}
		case reflect.Float64, reflect.Float32:
			return object{"type": "number"}
		default:
			return object{}
		}
	}
	describe(reflect.TypeFor[schema.Spec]())
	root := defs["Spec"].(object)
	delete(defs, "Spec")
	props := root["properties"].(object)
	props["specVersion"] = object{"const": 1}
	for _, k := range []string{"imports", "overrides"} {
		props[k] = object{"type": "array", "items": object{"type": "string"}, "uniqueItems": true}
	}
	props["fields"] = object{"type": "object", "additionalProperties": object{"oneOf": []object{{"type": "string"}, {"$ref": "#/$defs/Field"}}}}
	root["$schema"] = "https://json-schema.org/draft/2020-12/schema"
	root["$defs"] = defs
	return root
}
