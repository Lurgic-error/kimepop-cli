package schema

import (
	"encoding/json"
	"testing"
)

func TestAdvancedValueTypes(t *testing.T) {
	for _, tc := range []struct {
		kind           string
		valid, invalid any
	}{
		{"bigInteger", "1234567890123456789012345", "-0"},
		{"uuid", "46d063fc-fbfb-4fd4-831e-147fab2f7734", "wrong"},
		{"ulid", "01ARZ3NDEKTSV4RRFFQ69G5FAV", "Z1ARZ3NDEKTSV4RRFFQ69G5FAV"},
		{"dateOnly", "2024-02-29", "2025-02-29"},
		{"timeOnly", "00:11:55", "24:01:00"},
		{"timestamp", "2026-01-01T12:00:00.000000001Z", "2026-01-01"},
		{"duration", "120h30m", "one hour"},
		{"phone", "+255712345678", "0712345678"},
		{"url", "https://example.org/path", "javascript:alert(1)"},
		{"country", "TZ", "XX"},
		{"currency", "TZS", "AAA"},
		{"dateRange", map[string]any{"start": "2025-01-01", "end": "2025-01-02"}, map[string]any{"start": "2025-01-02", "end": "2025-01-01"}},
		{"coordinates", map[string]any{"latitude": -6.0, "longitude": 39.0}, map[string]any{"latitude": 98.0, "longitude": 40.0}},
		{"address", map[string]any{"country": "TZ", "city": "Dar es Salaam", "line1": "Office"}, map[string]any{"country": "XX", "city": "Town", "line1": "Office"}},
		{"localizedText", map[string]any{"en": "Hello", "sw": "Habari"}, map[string]any{"sw": ""}},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			f := Field{Type: tc.kind, Required: true}
			if err := f.Validate(tc.valid); err != nil {
				t.Error(err)
			}
			if err := f.Validate(tc.invalid); err == nil {
				t.Error("invalid value accepted")
			}
		})
	}
}

func TestFinancialValueTypes(t *testing.T) {
	for _, tc := range []struct{ def, valid, invalid string }{
		{`{"type":"money","precision":20,"scale":2,"currencies":["TZS"]}`, `{"amount":"999999999999999999.11","currency":"TZS"}`, `{"amount":"5.00","currency":"USD"}`},
		{`{"type":"quantity","precision":10,"scale":3,"units":["kg","g"]}`, `{"value":"120.100","unit":"kg"}`, `{"value":"120.100","unit":"L"}`},
		{`{"type":"percentage","precision":5,"scale":2}`, `"100.00"`, `"100.01"`},
		{`{"type":"decimal","precision":18,"scale":2,"min":"0.01"}`, `"0.01"`, `"0.00"`},
		{`{"type":"object","properties":{"name":{"type":"string","required":true},"country":{"type":"country"}}}`, `{"name":"Office","country":"TZ"}`, `{"name":"Office","unknown":"extra"}`},
		{`{"type":"string","array":true,"minItems":1,"maxItems":2,"uniqueItems":true}`, `["x","y"]`, `["x","x"]`},
	} {
		t.Run(tc.def, func(t *testing.T) {
			var f Field
			var v, bad any
			if err := json.Unmarshal([]byte(tc.def), &f); err != nil {
				t.Fatal(err)
			}
			if json.Unmarshal([]byte(tc.valid), &v) != nil || json.Unmarshal([]byte(tc.invalid), &bad) != nil {
				t.Fatal("invalid fixture")
			}
			if err := f.Validate(v); err != nil {
				t.Fatal(err)
			}
			if f.Validate(bad) == nil {
				t.Error("invalid input accepted")
			}
			raw, err := json.Marshal(f)
			var copy Field
			if err != nil || json.Unmarshal(raw, &copy) != nil || copy.Validate(v) != nil || copy.Validate(bad) == nil {
				t.Fatal("generated declaration lost constraints")
			}
		})
	}
}

func TestExactBoundsAndUnknownOptions(t *testing.T) {
	for _, def := range []string{`{"type":"decimal","min":0.01}`, `{"type":"decimal","max":""}`, `{"type":"decimal","min":"1","minExact":"2"}`, `{"type":"decimal","max":"1","maxExact":"2"}`, `{"type":"country","unknown":true}`, `{"type":"money","unknown":true}`, `{"type":false}`} {
		var f Field
		if json.Unmarshal([]byte(def), &f) == nil {
			t.Fatal("bad options accepted", def)
		}
	}
	var f Field
	if err := json.Unmarshal([]byte(`{"type":"decimal","precision":4,"scale":2,"max":"99.98"}`), &f); err != nil {
		t.Fatal(err)
	}
	if f.Validate("99.98") != nil || f.Validate("99.99") == nil {
		t.Fatal("decimal max ignored")
	}
	for _, kind := range []string{"object", "address", "money", "quantity", "localizedText", "coordinates", "dateRange"} {
		if (Field{Type: kind}).Validate("wrong") == nil {
			t.Error(kind)
		}
	}
	if (Field{Type: "localizedText"}).Validate(map[string]any{}) == nil {
		t.Fatal("empty translations")
	}
	if (Field{Type: "address"}).Validate(map[string]any{"country": "TZ", "line1": "a", "city": "city", "other": "b"}) == nil {
		t.Fatal("unknown address key")
	}
}
