package scaffold

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func tsType(f schema.Field) string {
	typ := "string"
	switch f.Type {
	case "integer", "number":
		typ = "number"
	case "boolean":
		typ = "boolean"
	case "enum":
		var choices []string
		for _, s := range f.Values {
			choices = append(choices, fmt.Sprintf("%q", s))
		}
		if len(choices) > 0 {
			typ = strings.Join(choices, " | ")
		}
	case "json", "actor", "attachment", "money", "quantity", "geometry", "object":
		typ = "unknown"
	}
	if f.Array {
		return "Array<" + typ + ">"
	}
	return typ
}
func (p project) ui() (object, string) {
	modules := object{}
	navigation := []object{}
	var types strings.Builder
	for _, key := range slices.Sorted(maps.Keys(p.modules)) {
		m := p.modules[key]
		form, columns, actions := []object{}, []object{}, []object{}
		search, filters, sort := []string{}, []string{}, []string{}
		lookups := object{}
		var req, res strings.Builder
		entity := strings.ToUpper(m.Entity[:1]) + m.Entity[1:]
		fmt.Fprintf(&req, "export interface %sRequest {\n", entity)
		fmt.Fprintf(&res, "export interface %sResponse {\n %q:string\n version:number\n", entity, m.ID)
		for _, k := range slices.Sorted(maps.Keys(m.Fields)) {
			f := m.Fields[k]
			if !f.Public() {
				continue
			}
			field := object{"key": k, "label": strings.Join(words(k), " "), "description": f.Description, "required": f.Required, "validation": fieldSchema(f), "options": f.Values}
			if f.InList == nil || *f.InList {
				columns = append(columns, field)
			}
			if f.Type == "ref" {
				lookups[k] = f.To
			}
			if f.Searchable {
				search = append(search, k)
			}
			if f.ListFilter() {
				filters = append(filters, k)
			}
			if !f.Array {
				sort = append(sort, k)
			}
			fmt.Fprintf(&res, " %q?:%s\n", k, tsType(f))
			if f.Computed == nil && f.Numbering == nil && !f.Parent {
				form = append(form, field)
				optional := "?"
				if f.Required && f.Default == nil {
					optional = ""
				}
				fmt.Fprintf(&req, " %q%s:%s\n", k, optional, tsType(f))
			}
		}
		fmt.Fprintf(&types, "%s}\n%s}\n", req.String(), res.String())
		for _, r := range m.Routes {
			if r.Bulk {
				continue
			}
			actions = append(actions, object{"operation": operationID(m, r), "action": r.Action, "permission": r.Permission, "from": m.CustomActions[r.Action].From, "to": m.CustomActions[r.Action].To})
			if r.Action == "list" && !strings.Contains(r.Path, "{") {
				navigation = append(navigation, object{"key": key, "label": entity, "permission": r.Permission, "operation": operationID(m, r)})
			}
		}
		modules[key] = object{"form": form, "columns": columns, "actions": actions, "search": search, "filters": filters, "sort": sort, "lookups": lookups, "statuses": m.Statuses, "transitions": m.Transitions}
	}
	return object{"modules": modules, "navigation": navigation, "dashboard": object{"kind": "table", "widgets": navigation}}, types.String()
}
func (p project) portable(ops map[string]core.Operation) plan {
	rows := [][3]string{}
	var java, kotlin, cs strings.Builder
	for _, id := range slices.Sorted(maps.Keys(ops)) {
		op := ops[id]
		rows = append(rows, [3]string{id, op.Method, op.Path})
		fmt.Fprintf(&java, "    routes.put(%q,new String[]{%q,%q});\n", id, op.Method, op.Path)
		fmt.Fprintf(&kotlin, "  %q to (%q to %q),\n", id, op.Method, op.Path)
		fmt.Fprintf(&cs, " [%q]=(%q,%q),\n", id, op.Method, op.Path)
	}
	raw, _ := json.Marshal(rows)
	data := string(raw)
	swap := strings.NewReplacer("@ROUTES@", data, "@DART@", strings.ReplaceAll(data, "$", "\\$"), "@SWIFT@", data, "@JAVA@", java.String(), "@KOTLIN@", strings.ReplaceAll(kotlin.String(), "$", "\\$"), "@CS@", cs.String())
	files := plan{}
	for _, name := range strings.Fields("client.mjs client.test.mjs client.d.mts query.ts Client.cs Client.kt Client.java Client.swift client.dart client.py README.md admin/admin.mjs admin/index.html") {
		b := asset(projectAssets + "clients/" + filepath.Base(name))
		files["sdk/"+name] = fileData([]byte(swap.Replace(string(b))))
	}
	for _, name := range []string{"choices.mjs", "choices.css"} {
		files["sdk/admin/"+name] = fileData(asset("internal/core/portal/" + name))
	}
	ui, types := p.ui()
	files["sdk/client.ts"] = fileData([]byte("export * from './client.mjs'\nexport const operations=" + data + " as const\n" + types))
	files["sdk/ui.json"] = fileData(pretty(ui))
	digest := contentHash(append(slices.Clone(raw), files["sdk/ui.json"].data...))
	files["sdk/manifest.json"] = fileData(pretty(object{"version": version, "digest": digest}))
	var notes strings.Builder
	fmt.Fprintf(&notes, "## %s · %s\n\n", version, digest)
	for _, row := range rows {
		fmt.Fprintf(&notes, "- %s %s %s\n", cell(row[0]), row[1], cell(row[2]))
	}
	files["sdk/CHANGELOG.md"] = fileData([]byte(notes.String() + "\n"))
	return files
}

// A missing or changed digest means the destination is application-owned.
func (p project) writeClients(files plan, o options, out io.Writer) error {
	var prior map[string]string
	const lock = "sdk/.generated.json"
	if raw, err := os.ReadFile(filepath.Join(p.root, lock)); err == nil {
		if json.Unmarshal(raw, &prior) != nil {
			return fmt.Errorf("invalid SDK inventory")
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	const history = "sdk/CHANGELOG.md"
	if prior[history] != "" {
		previous, err := os.ReadFile(filepath.Join(p.root, history))
		if err != nil || contentHash(previous) != prior[history] {
			return fmt.Errorf("preserving authored SDK history")
		}
		current := files[history].data
		if !bytes.HasPrefix(previous, current) {
			previous = append(current, previous...)
		}
		files[history] = fileData(previous)
	}
	next := map[string]string{}
	for name, v := range files {
		if name != "sdk/client_gen.go" || prior[name] != "" {
			if b, err := os.ReadFile(filepath.Join(p.root, name)); err == nil && contentHash(b) != prior[name] && contentHash(b) != contentHash(v.data) {
				return fmt.Errorf("preserving authored SDK file %s", name)
			}
		}
		next[name] = contentHash(v.data)
	}
	files[lock] = fileData(pretty(next))
	return files.apply(p.root, "sdk", o, out)
}
