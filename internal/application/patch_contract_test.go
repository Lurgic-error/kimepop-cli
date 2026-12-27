package application

import (
	"reflect"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestPatchSequenceRespectsPriorSnapshot(t *testing.T) {
	var m Module
	m.Fields = map[string]schema.Field{"a": {Type: "string"}, "b": {Type: "string"}, "c": {Type: "string"}, "fixed": {Immutable: true}, "hidden": {InputOnly: true}}
	before := Record{"a": "one", "b": "two", "fixed": "held", "hidden": "protected"}
	delta, err := patchFields(m, before, []Record{
		{"op": "test", "path": "/a", "value": "one"},
		{"op": "copy", "from": "/a", "path": "/c"},
		{"op": "move", "from": "/b", "path": "/a"},
		{"op": "test", "path": "/c", "value": "one"},
		{"op": "replace", "path": "/c", "value": "three"},
		{"op": "remove", "path": "/a"},
		{"op": "add", "path": "/b", "value": "restored"},
	})
	if err != nil || !reflect.DeepEqual(delta, Record{"a": nil, "b": "restored", "c": "three"}) {
		t.Fatal("patch order", err)
	}
	for _, invalid := range []Record{
		{"op": "replace", "path": "/fixed", "value": "changed"},
		{"op": "move", "from": "/hidden", "path": "/a"},
		{"op": "copy", "from": "/c", "path": "/a"},
		{"op": "test", "path": "/a", "value": "stale"},
		{"op": "remove", "path": "/c"},
		{"op": "replace", "path": "/c", "value": "three"},
		{"op": "add", "path": "/a"},
		{"op": "remove", "path": "/a/path"},
		{"op": "custom", "path": "/b"},
	} {
		if fields, err := patchFields(m, before, []Record{{"op": "replace", "path": "/b", "value": "draft"}, invalid}); err == nil || fields != nil {
			t.Fatal("failed operation returned partial changes")
		}
	}
	if before["a"] != "one" || before["b"] != "two" || len(before) != 4 {
		t.Fatal("mutated confirmed record")
	}
}
func TestMergePatchNestedRemoval(t *testing.T) {
	old := Record{"nested": Record{"old": "retained", "removed": 1}, "items": []any{1, 2}}
	patch := Record{"nested": Record{"removed": nil}, "items": []any{3}, "added": Record{"x": true}}
	want := Record{"nested": Record{"old": "retained"}, "items": []any{3}, "added": Record{"x": true}}
	if !reflect.DeepEqual(mergePatch(old, patch), want) || old["nested"].(Record)["removed"] != 1 {
		t.Fatal("merge changed prior data or retained a deleted key")
	}
}
