package application

import (
	"maps"
	"reflect"
	"strings"
)

// Merge recursively only within a client-owned field. The service validates
// the resulting candidate and keeps framework metadata out of the patch.
func mergePatch(previous, value any) any {
	patch, ok := value.(Record)
	if !ok {
		return value
	}
	original, _ := previous.(Record)
	result := maps.Clone(original)
	if result == nil {
		result = Record{}
	}
	for k, v := range patch {
		if v == nil {
			delete(result, k)
		} else {
			result[k] = mergePatch(original[k], v)
		}
	}
	return result
}

func patchFields(m Module, prior Record, ops []Record) (Record, error) {
	fields := Record{}
	current := maps.Clone(prior)
	path := func(v any) string {
		raw, _ := v.(string)
		k, ok := strings.CutPrefix(raw, "/")
		f, declared := m.Fields[k]
		if !ok || !declared || f.Locked() || !f.Public() {
			return ""
		}
		return k
	}
	for _, op := range ops {
		k := path(op["path"])
		if k == "" {
			return nil, bad("Unsupported patch path")
		}
		value, given := op["value"]
		_, exists := current[k]
		switch op["op"] {
		case "test":
			if !given || !exists || !reflect.DeepEqual(current[k], value) {
				return nil, ErrConflict
			}
			continue
		case "remove":
			if !exists {
				return nil, ErrConflict
			}
			delete(current, k)
			fields[k] = nil
			continue
		case "add", "replace":
			if !given {
				return nil, bad("Missing patch value")
			}
			if op["op"] == "replace" && !exists {
				return nil, ErrConflict
			}
		case "copy", "move":
			src := path(op["from"])
			if src == "" {
				return nil, bad("Unsupported patch source")
			}
			value, exists = current[src]
			if !exists {
				return nil, ErrConflict
			}
			if op["op"] == "move" {
				delete(current, src)
				fields[src] = nil
			}
		default:
			return nil, bad("Unknown patch operation")
		}
		current[k] = value
		fields[k] = value
	}
	return fields, nil
}
