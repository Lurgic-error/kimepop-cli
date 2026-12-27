package schema

import (
	"math"
	"testing"
)

func TestFiniteNumbers(t *testing.T) {
	for _, v := range []float64{math.NaN(), math.Inf(1), math.Inf(-1)} {
		if err := (Field{Type: "number"}).Validate(v); err == nil {
			t.Errorf("accepted %v from a hook or query", v)
		}
	}
}

func TestFieldRules(t *testing.T) {
	min, max := 2.0, 4.0
	for _, tc := range []struct {
		field Field
		value any
		ok    bool
	}{
		{Field{Type: "integer"}, 3.5, false},
		{Field{Type: "number", Min: &min, Max: &max}, 4.0, true},
		{Field{Type: "number", Min: &min, Max: &max}, 4.01, false},
		{Field{Type: "date"}, "2024-02-29", true},
		{Field{Type: "date"}, "2025-02-29", false},
		{Field{Type: "actor"}, map[string]any{"userId": []any{"bad"}}, false},
		{Field{Type: "email", Array: true}, []any{"test@example.com", "bad"}, false},
		{Field{Type: "enum", Values: []string{"red", "blue"}}, "green", false},
		{Field{Type: "string", Required: true, Array: true}, []any{}, false},
	} {
		if err := tc.field.Validate(tc.value); (err == nil) != tc.ok {
			t.Errorf("type %s value %v got %v", tc.field.Type, tc.value, err)
		}
	}
}
