package schema

import (
	"testing"
	"time"
)

func TestExactArithmetic(t *testing.T) {
	for _, tc := range []struct {
		op, round string
		a, b      any
		want      string
	}{
		{"add", "exact", "0.10", "0.20", "0.30"},
		{"subtract", "exact", "0.10", "0.20", "-0.10"},
		{"multiply", "exact", "123.45", int64(3), "370.35"},
		{"basisPoints", "exact", 17, 40, "4250.00"},
		{"basisPoints", "halfEven", 1, 6, "1666.67"},
		{"basisPoints", "exact", 17, 0, ""},
		{"divide", "halfEven", "1.01", 2, "0.50"},
		{"divide", "halfEven", "-1.03", 2, "-0.52"},
		{"divide", "halfUp", "-1.01", 2, "-0.51"},
		{"divide", "truncate", "-1.03", 2, "-0.51"},
		{"divide", "exact", "1.03", 2, ""},
		{"multiply", "exact", "999999.99", 2, ""},
		{"divide", "exact", "1.03", 0, ""},
		{"subtract", "exact", "1.03", nil, ""},
		{"add", "exact", "1.03", "1e30", ""},
		{"add", "exact", "1.03", 1.1, ""},
		{"add", "exact", "1.03", "abc", ""},
	} {
		f := Field{Type: "decimal", Precision: 8, Scale: 2, Computed: &Formula{Op: tc.op, Rounding: tc.round, Version: 1, Args: []string{"a", "b"}}}
		got, err := f.Calculate(map[string]any{"a": tc.a, "b": tc.b})
		if (tc.want == "") != (err != nil) || err == nil && got != tc.want {
			t.Errorf("%v got %s %v", tc, got, err)
		}
	}
}
func TestNumberingCalendar(t *testing.T) {
	n := Numbering{Format: "{scope}/{fiscalYear}/{month}/{year}/{number}-A", Scope: "branch", FiscalMonth: 7}
	for _, tc := range []struct{ day, code, want string }{
		{"2026-06-30", "A", "A/2025/2026-06/2026/{number}-A"},
		{"2026-07-01", "A", "A/2026/2026-07/2026/{number}-A"},
		{"2026-07-01", "{number}", ""},
	} {
		day, _ := time.Parse(time.DateOnly, tc.day)
		got, err := n.Pattern(day, map[string]any{"branch": tc.code})
		if got != tc.want || (err != nil) != (tc.want == "") {
			t.Error(got, err)
		}
	}
}

func TestFormulaFailures(t *testing.T) {
	f := Field{Type: "decimal", Precision: 6, Scale: 2, Computed: &Formula{Op: "sum", Args: []string{"values"}}}
	for _, v := range []any{true, make([]any, 10001), []any{"0.01", "abc"}} {
		if _, err := f.Calculate(map[string]any{"values": v}); err == nil {
			t.Fatal("invalid sum")
		}
	}
	f.Computed = &Formula{Op: "if", Args: []string{"enabled", "a", "b"}}
	for _, flag := range []any{"true", false, true} {
		if _, err := f.Calculate(map[string]any{"enabled": flag}); err == nil {
			t.Fatal("invalid condition or missing value")
		}
	}
	f.Computed = &Formula{Op: "addDays", Args: []string{"start", "days"}}
	if _, err := f.Calculate(map[string]any{"start": "2026-02-29", "days": 0}); err == nil {
		t.Fatal("invalid date")
	}
	var m Module
	m.Fields = map[string]Field{"n": {Type: "sequence", Numbering: &Numbering{Format: "{scope}-{number}", Scope: "name"}}}
	if _, err := m.DerivedOrder(); err == nil {
		t.Fatal("missing scope")
	}
	m.Fields["n"] = Field{Type: "sequence"}
	if _, err := m.DerivedOrder(); err == nil {
		t.Fatal("missing numbering")
	}
	m.Fields["n"] = Field{Type: "decimal", Computed: &Formula{Op: "add", Args: []string{"secret", "b"}, Version: 1}}
	m.Fields["secret"] = Field{Type: "decimal", InputOnly: true}
	if _, err := m.DerivedOrder(); err == nil {
		t.Fatal("secret operand")
	}
}

func TestNumberReservationStart(t *testing.T) {
	n := &Numbering{Format: "T-{number}", Gapless: true, ReserveUntil: "review", VoidOn: "approved"}
	m := Module{Spec: Spec{
		Statuses:      []string{"review", "draft", "approved", "archived"},
		InitialStatus: "draft",
		Fields:        map[string]Field{"serial": {Type: "sequence", Numbering: n}},
	}}
	if _, err := m.DerivedOrder(); err != nil {
		t.Fatal(err)
	}
	for _, values := range [][2]string{{"draft", "approved"}, {"review", "draft"}, {"approved", "approved"}, {"absent", "approved"}, {"review", "archived"}} {
		n.ReserveUntil, n.VoidOn = values[0], values[1]
		if _, err := m.DerivedOrder(); err == nil {
			t.Errorf("accepted invalid lifecycle %q", values)
		}
	}
	n.ReserveUntil, n.VoidOn = "review", "approved"
	m.InitialStatus = ""
	if _, err := m.DerivedOrder(); err == nil {
		t.Fatal("accepted implicit initial state as reservation target")
	}
}
