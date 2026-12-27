package scaffold

import (
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"os"
	"reflect"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Compare generated wire contracts, ignoring narrative-only metadata.
// Changed validation constraints require review even if a caller might
// tolerate them. Never execute a schema or follow external references.
func contractInventory(raw []byte) (object, error) {
	var doc struct {
		OpenAPI    string                       `json:"openapi"`
		Paths      map[string]map[string]object `json:"paths"`
		Components struct {
			Schemas map[string]object `json:"schemas"`
		} `json:"components"`
	}
	if schema.CheckJSON(raw) != nil || json.Unmarshal(raw, &doc) != nil || !strings.HasPrefix(doc.OpenAPI, "3.") || doc.Paths == nil {
		return nil, fmt.Errorf("expected OpenAPI 3 JSON")
	}
	entries := object{}
	for path, methods := range doc.Paths {
		if strings.ContainsAny(path, "\r\n\t") {
			return nil, fmt.Errorf("invalid path")
		}
		for method, op := range methods {
			if !slices.Contains([]string{"get", "post", "patch", "put", "delete", "head", "options"}, method) {
				continue
			}
			label := strings.ToUpper(method) + " " + path
			entries[label] = []any{op["operationId"], op["x-permission"], op["security"], op["parameters"], op["requestBody"], op["responses"]}
		}
	}
	for name, def := range doc.Components.Schemas {
		fields, _ := def["properties"].(object)
		for k, field := range fields {
			if strings.ContainsAny(name+k, "\r\n\t") {
				return nil, fmt.Errorf("invalid schema name")
			}
			if spec, ok := field.(object); ok {
				delete(spec, "example")
				delete(spec, "description")
			}
			entries[name+"."+k] = field
		}
		entries["schema "+name] = []any{def["required"], def["type"], def["enum"]}
	}
	return entries, nil
}
func (p project) apiDiff(file string, out io.Writer) error {
	old, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	before, err := contractInventory(old)
	if err != nil {
		return err
	}
	raw, _ := p.docs()
	after, err := contractInventory(raw)
	if err != nil {
		return err
	}
	fmt.Fprintln(out, "# API changes")
	breaking := false
	for _, key := range slices.Sorted(maps.Keys(before)) {
		if field, exists := after[key]; !exists {
			fmt.Fprintln(out, "-", key)
			breaking = true
		} else if !reflect.DeepEqual(field, before[key]) {
			fmt.Fprintln(out, "~", key)
			breaking = true
		}
	}
	for _, key := range slices.Sorted(maps.Keys(after)) {
		if _, exists := before[key]; !exists {
			fmt.Fprintln(out, "+", key)
		}
	}
	if breaking {
		return fmt.Errorf("removed or changed contract requires compatibility review")
	}
	return nil
}
