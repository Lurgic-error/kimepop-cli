package scaffold

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"slices"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Only an additive optional field is accepted automatically. Existing-field
// changes and any module-level changes require an explicit compatibility review.
func (p project) specDiff(key, baseline string, out io.Writer) error {
	current, ok := p.specs[key]
	if !ok {
		return fmt.Errorf("unknown module %s", key)
	}
	previous, err := readSpec(p.root, baseline)
	if err != nil {
		return err
	}
	if previous.Name != current.Name {
		return fmt.Errorf("baseline module name mismatch")
	}
	fields := map[string]bool{}
	for k := range previous.Fields {
		fields[k] = true
	}
	for k := range current.Fields {
		fields[k] = true
	}
	changes := []object{}
	compatible := true
	record := func(field, change string, safe bool) {
		changes = append(changes, object{"path": field, "change": change, "compatible": safe})
		compatible = compatible && safe
	}
	for _, name := range slices.Sorted(maps.Keys(fields)) {
		before, had := previous.Fields[name]
		after, has := current.Fields[name]
		switch {
		case !has:
			record("fields."+name, "removed", false)
		case !had:
			record("fields."+name, "added", !after.Required && len(after.RequiredWhen) == 0 && !after.Unique && after.Type != "ref" && after.Computed == nil)
		case !bytes.Equal(pretty(before), pretty(after)):
			record("fields."+name, "changed", false)
		}
	}
	properties := func(s schema.Spec) map[string]json.RawMessage {
		s.Fields = nil
		var result map[string]json.RawMessage
		if err := json.Unmarshal(pretty(s), &result); err != nil {
			panic(err)
		}
		return result
	}
	old, next := properties(previous), properties(current)
	keys := maps.Clone(old)
	maps.Copy(keys, next)
	for _, k := range slices.Sorted(maps.Keys(keys)) {
		if !bytes.Equal(old[k], next[k]) {
			record(k, "changed", false)
		}
	}
	if err := json.NewEncoder(out).Encode(object{"changes": changes, "compatible": compatible, "module": key}); err != nil {
		return err
	}
	if !compatible {
		return fmt.Errorf("specification changes require compatibility review")
	}
	return nil
}
