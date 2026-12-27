package application

import (
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"testing"
)

// Invalid client values must never become valid zeroes, false or epoch dates.
func TestRequestCoercionProfiles(t *testing.T) {
	for _, tc := range []struct {
		kind  string
		input any
	}{
		{"number", nil}, {"number", true}, {"integer", "  "}, {"integer", "0x10"}, {"integer", "1_000"},
		{"boolean", "other"}, {"boolean", 1.0}, {"date", 0.0}, {"number", "0x1p4"},
	} {
		f := schema.Field{Type: tc.kind, Required: true}
		if got := normalize(f, tc.input); f.Validate(got) == nil {
			t.Errorf("%s %v silently converted to %v", tc.kind, tc.input, got)
		}
	}
}
