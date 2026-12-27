package schema

import (
	"encoding/json"
	"maps"
	"math"
	"strings"
	"testing"
)

func TestFieldShapes(t *testing.T) {
	attachment := map[string]any{"attachmentId": "a", "originalName": "input", "storedName": "stored", "mimeType": "image/png", "url": "/file", "size": 12.0}
	f := Field{Type: "attachment"}
	if f.Validate(attachment) != nil {
		t.Fatal("valid attachment")
	}
	for key := range attachment {
		invalid := maps.Clone(attachment)
		delete(invalid, key)
		if f.Validate(invalid) == nil {
			t.Errorf("accepted attachment without %s", key)
		}
	}
	for _, v := range []any{-1.0, math.Inf(1), math.NaN(), 0.5, "10"} {
		invalid := maps.Clone(attachment)
		invalid["size"] = v
		if f.Validate(invalid) == nil {
			t.Errorf("accepted invalid byte count %v", v)
		}
	}
	for _, tc := range []struct {
		kind  string
		value any
	}{
		{"string", []any{nil}}, {"ref", []any{""}}, {"json", []any{false}}, {"actor", []any{map[string]any{"userId": " "}}}, {"integer", []any{1e22}},
	} {
		if (Field{Type: tc.kind, Array: true}).Validate(tc.value) == nil {
			t.Errorf("invalid %s array", tc.kind)
		}
	}
	if (Field{Type: "string", Pattern: "^ok$"}).Validate("bad") == nil {
		t.Fatal("pattern ignored")
	}
}

func TestIndexWireFormat(t *testing.T) {
	for _, raw := range []string{`{"fields":{"code":1,"code":-1}}`, `{"fields":{"code":3}}`, `{"fields":null}`, `{"fields":{}}`, `{"fields":{"a":1},"options":{"unknown":true}}`} {
		var i Index
		if json.Unmarshal([]byte(raw), &i) == nil {
			t.Errorf("invalid index accepted: %s", raw)
		}
	}
	var list Strings
	for _, raw := range []string{`["draft"]`, `"draft"`} {
		if err := json.Unmarshal([]byte(raw), &list); err != nil || len(list) != 1 || list[0] != "draft" {
			t.Fatal(raw)
		}
	}
	if json.Unmarshal([]byte("true"), &list) == nil {
		t.Fatal("boolean list")
	}
	m := Decode(`{"name":"invoice","fields":{"key":{"type":"string"}},"indexes":[{"fields":{"key":"text"}}]}`)
	raw, err := json.Marshal(m)
	if err != nil || !strings.Contains(string(raw), `"key":"text"`) {
		t.Fatal("text direction lost")
	}
	defer func() {
		if recover() == nil {
			t.Error("embedded corrupt module silently accepted")
		}
	}()
	Decode("{")
}
