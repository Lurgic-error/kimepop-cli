package schema

import (
	"strings"
	"testing"
	"time"
)

func TestDefinitionBoundaryAndNestedKeys(t *testing.T) {
	nested := func(n int) string { return strings.Repeat("[", n) + "false" + strings.Repeat("]", n) }
	for _, value := range []string{nested(100), `{"services":[{"name":"one"},{"name":"two"}],"version":1}`, `[null,123456789012345678901234567890,{},[]]`} {
		if err := CheckJSON([]byte(value)); err != nil {
			t.Fatal(err)
		}
	}
	for _, value := range []string{nested(101), string([]byte{0xff}), "", `{"field":1,"Field":2}`, `{"field":{"owner":"a","\u006fwner":"b"}}`, `{"items":[`, `{"a":false,}`, `{} []`, `null true`} {
		if err := CheckJSON([]byte(value)); err == nil {
			t.Fatal("accepted ambiguous or incomplete project data")
		}
	}
}

func TestGeneratedDefaultsAndFiscalScope(t *testing.T) {
	for field, want := range map[string]string{"date": "now", "timestamp": "now", "dateOnly": "today", "uuid": "uuid", "ref": "", "string": ""} {
		if got := DynamicDefault(field); got != want {
			t.Errorf("default for %s = %q", field, got)
		}
	}
	n := Numbering{Scope: "region", FiscalMonth: 7, Format: "{scope}/{fiscalYear}/{month}/{number}"}
	july := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	for at, want := range map[time.Time]string{july: "EAST/2026/2026-07/{number}", july.Add(-time.Second): "EAST/2025/2026-06/{number}"} {
		if got, err := n.Pattern(at, map[string]any{"region": "EAST"}); err != nil || got != want {
			t.Fatalf("pattern %q, %v", got, err)
		}
	}
	if _, err := n.Pattern(july, map[string]any{"region": "EAST/1"}); err == nil {
		t.Fatal("ambiguous scope")
	}
}

func TestExactFormulaBoundaries(t *testing.T) {
	field := Field{Type: "decimal", Precision: 8, Scale: 2}
	for _, tc := range []struct {
		op, round   string
		left, right any
		want        string
	}{
		{"add", "", int64(2), "0.03", "2.03"}, {"multiply", "", float64(3), "0.02", "0.06"}, {"subtract", "", "0.01", 2, "-1.99"},
		{"divide", "truncate", "-1", 6, "-0.16"}, {"divide", "halfUp", "-1", 8, "-0.13"}, {"divide", "halfEven", "-1", 8, "-0.12"},
		{"divide", "", 1, 3, ""}, {"divide", "halfEven", 1, 0, ""}, {"countShare", "halfUp", 2, 3, "6666.67"},
		{"countShare", "halfUp", 3, 2, ""}, {"countShare", "", 0, 0, ""}, {"basisPoints", "", 1, 4, "2500.00"},
		{"add", "", 0.1, 1, ""}, {"add", "", 1, "1e2", ""}, {"add", "", nil, 1, ""}, {"add", "", 1, strings.Repeat("1", 41), ""},
		{"multiply", "", 1, "word", ""}, {"unknown", "", 1, 2, ""},
	} {
		field.Computed = &Formula{Op: tc.op, Version: 1, Args: []string{"a", "b"}, Rounding: tc.round}
		got, err := field.Calculate(map[string]any{"a": tc.left, "b": tc.right})
		if tc.want == "" && err == nil || tc.want != "" && (err != nil || got != tc.want) {
			t.Errorf("operation %s yielded %s, %v, want %q", tc.op, got, err, tc.want)
		}
	}
	for _, tc := range []struct {
		op    string
		args  []string
		value any
	}{
		{"sum", []string{"items"}, make([]any, 10001)}, {"sum", []string{"items"}, []any{"1", true}},
		{"if", []string{"items", "a", "b"}, "yes"}, {"if", []string{"items", "a", "b"}, true},
		{"divide", []string{"items"}, 1}, {"add", nil, nil},
	} {
		field.Computed = &Formula{Op: tc.op, Args: tc.args, Version: 1}
		if _, err := field.Calculate(map[string]any{"items": tc.value}); err == nil {
			t.Errorf("invalid %s accepted", tc.op)
		}
	}
}

func TestScopedSnapshotAndDeadlineDependencies(t *testing.T) {
	ref := Field{Type: "ref", To: "tariff", Mode: "snapshot", Copy: map[string]string{"delay": "days"}}
	due := Field{Type: "dateOnly", Computed: &Formula{Op: "addDays", Version: 1, Args: []string{"start", "delay"}}}
	m := Module{Spec: Spec{Fields: map[string]Field{
		"tariffId": ref, "delay": {Type: "integer", Internal: true}, "start": {Type: "dateOnly"}, "due": due,
	}}}
	if order, err := m.DerivedOrder(); err != nil || len(order) != 1 || order[0] != "due" {
		t.Fatal("snapshot dependency lost", err)
	}
	if got, err := due.Calculate(map[string]any{"start": "2024-02-28", "delay": 1}); err != nil || got != "2024-02-29" {
		t.Fatal("invalid due date")
	}
	for _, delay := range []any{0.5, -3652059, "days", nil} {
		if _, err := due.Calculate(map[string]any{"start": "2024-02-28", "delay": delay}); err == nil {
			t.Fatal("invalid delay accepted")
		}
	}
	ref.Array = true
	m.Fields["tariffId"] = ref
	if _, err := m.DerivedOrder(); err == nil {
		t.Fatal("list cannot supply a single snapshot")
	}
	delete(m.Fields, "tariffId")
	if _, err := m.DerivedOrder(); err == nil {
		t.Fatal("internal value requires a snapshot")
	}
}

func TestScopedSequenceSettings(t *testing.T) {
	n := Numbering{Scope: "region", Format: "{scope}/{number}", ReserveUntil: "issued", VoidOn: "cancelled"}
	m := Module{Spec: Spec{Statuses: []string{"draft", "issued", "cancelled", "archived"}, Fields: map[string]Field{
		"region": {Type: "string", Required: true, Immutable: true}, "serial": {Type: "sequence", Numbering: &n},
	}}}
	if _, err := m.DerivedOrder(); err != nil {
		t.Fatal(err)
	}
	for _, edit := range []func(*Numbering){
		func(n *Numbering) { n.Scope = "other" }, func(n *Numbering) { n.Format = "{number}" }, func(n *Numbering) { n.Width = 19 },
		func(n *Numbering) { n.ReserveUntil = "draft" }, func(n *Numbering) { n.VoidOn = "archived" }, func(n *Numbering) { n.VoidOn = n.ReserveUntil },
	} {
		bad := n
		edit(&bad)
		m.Fields["serial"] = Field{Type: "sequence", Numbering: &bad}
		if _, err := m.DerivedOrder(); err == nil {
			t.Fatal("invalid sequence lifecycle accepted")
		}
	}
	m.Fields["serial"] = Field{Type: "sequence"}
	if _, err := m.DerivedOrder(); err == nil {
		t.Fatal("missing numbering accepted")
	}
}
