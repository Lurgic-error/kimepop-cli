package application

import (
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestStableValidationFailure(t *testing.T) {
	fields := map[string]schema.Field{
		"quantity": {Type: "number"},
		"weight":   {Type: "number"},
		"dates":    {Type: "date", Array: true},
		"flags":    {Type: "boolean", Array: true},
	}
	input := Record{"quantity": true, "weight": true, "dates": []any{nil}, "flags": []any{"bad"}}
	for _, name := range []string{"quantity", "weight", "dates", "flags"} {
		for range 100 {
			err := validate(fields, input)
			if e, ok := err.(Problem); !ok || e.Field != name {
				t.Fatalf("expected %s, got %v", name, err)
			}
		}
		delete(input, name)
	}
	if err := validate(fields, input); err != nil {
		t.Fatal(err)
	}
}
