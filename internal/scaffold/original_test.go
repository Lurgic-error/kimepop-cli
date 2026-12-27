package scaffold

import (
	"fmt"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/scripts/replay"
)

func TestOriginalNamingAssertions(t *testing.T) {
	replay.Run(t, "inflection", func(method string, args []any) (any, error) {
		raw := args[0].(string)
		switch method {
		case "singular":
			return singular(raw), nil
		case "plural":
			return plural(raw), nil
		case "names":
			var one, many string
			if len(args) > 1 {
				opts := args[1].(map[string]any)
				one, _ = opts["singular"].(string)
				many, _ = opts["plural"].(string)
			}
			entity, path, prefix := names(raw, one, many)
			if entity == "" {
				return nil, fmt.Errorf("Invalid entity name")
			}
			title := func(s string) string { return strings.ToUpper(s[:1]) + s[1:] }
			return map[string]string{"singular": title(entity), "plural": title(camel(words(path))), "idField": entity + "Id", "camelSingular": entity, "eventPrefix": prefix, "kebabPlural": path}, nil
		}
		panic("unknown naming operation")
	})
}

func TestIncompleteLifecycleDefinesTerminalStates(t *testing.T) {
	spec := schema.Spec{Name: "record", Statuses: []string{"draft", "done"}, Transitions: map[string][]string{"draft": {"done"}}}
	m, err := compile("record", spec, nil)
	if err != nil {
		t.Fatal(err)
	}
	if end, ok := m.Transitions["done"]; !ok || end == nil || len(end) != 0 {
		t.Fatal("omitted status in a declared graph must be explicitly terminal")
	}
	if len(spec.Transitions) != 1 {
		t.Fatal("normalization mutated the input")
	}
}
