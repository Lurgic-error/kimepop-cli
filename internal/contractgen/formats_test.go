package contractgen

import (
	"encoding/json"
	"testing"
)

func TestOpenAPIFormatsAndDefaults(t *testing.T) {
	for _, tc := range []struct{ format, valid, invalid string }{
		{"uuid", "20d726bf-74f5-4391-a716-47518f315357", "20d726bf74f54391a71647518f315357"},
		{"date", "2024-02-29", "2025-02-29"},
		{"date-time", "2025-12-24T17:30:00+03:00", "2025-12-24T17:30:00"},
		{"uri", "urn:example:ticket", "relative/path"},
	} {
		rule := encoded(object{"type": "string", "format": tc.format, "default": tc.valid})
		s, err := parseShape(rule)
		if err != nil {
			t.Error(tc.format, err)
			continue
		}
		if _, err := goType(s); err != nil {
			t.Error(err)
		}
		for _, v := range []string{tc.valid, tc.invalid} {
			var out string
			if err := decodeValue([]byte(encoded(v)), rule, &out); (err == nil) != (v == tc.valid) {
				t.Error(tc.format, v, err)
			}
		}
	}
	for _, rule := range []string{
		`{"type":"string","format":"date","default":"2025-02-29"}`,
		`{"type":"integer","format":"uuid"}`,
		`{"type":"integer","minimum":1,"default":0}`,
		`{"type":"string","enum":["a"],"default":"b"}`,
		`{"type":"integer","default":"2"}`,
		`{"type":"object","properties":{"ok":{"type":"boolean","default":1}}}`,
	} {
		s, err := parseShape(rule)
		if err == nil {
			_, err = goType(s)
		}
		if err == nil {
			t.Error("accepted", rule)
		}
	}
	rule := `{"type":"integer","default":9007199254740993,"minimum":9007199254740993}`
	s, err := parseShape(rule)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = goType(s); err != nil {
		t.Fatal(err)
	}
	required := `{"type":"object","properties":{"count":` + rule + `},"required":["count"]}`
	var target json.RawMessage
	if decodeValue([]byte("{}"), required, &target) == nil {
		t.Error("default supplied missing required field")
	}
}
