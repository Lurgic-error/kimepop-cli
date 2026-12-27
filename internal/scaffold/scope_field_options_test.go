package scaffold

import (
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestScopeFieldOptions(t *testing.T) {
	for _, kind := range []string{"enum", "string"} {
		t.Run(kind, func(t *testing.T) {
			field := schema.Field{Type: kind, Required: true}
			if kind == "enum" {
				field.Values = []string{"HQ", "EA"}
			}
			fields := map[string]schema.Field{"serial": {Type: "sequence", Numbering: &schema.Numbering{Format: "{number}", Start: 1}}, "branch": field}
			if err := applyFieldOptions(fields, `{"serial":{"scope":"branch","format":"INV-{scope}-{fiscalYear}-{number}","fiscalMonth":7,"start":9,"width":6},"branch":{"updatable":false}}`); err != nil {
				t.Fatal(err)
			}
			if !fields["branch"].Immutable {
				t.Fatal("number scope must be immutable even during business actions")
			}
			n := fields["serial"].Numbering
			for month, want := range map[time.Month]string{6: "INV-HQ-2025-{number}", 7: "INV-HQ-2026-{number}"} {
				pattern, err := n.Pattern(time.Date(2026, month, 1, 0, 0, 0, 0, time.UTC), map[string]any{"branch": "HQ"})
				if err != nil || pattern != want {
					t.Fatal(pattern, err)
				}
			}
		})
	}
}

func TestScopeFieldOptionsRefuseUnavailableTargets(t *testing.T) {
	minLength := 65
	for _, change := range []func(*schema.Field){
		func(f *schema.Field) { f.Required = false }, func(f *schema.Field) { f.InputOnly = true },
		func(f *schema.Field) { f.Type = "integer" }, func(f *schema.Field) { f.Array = true },
		func(f *schema.Field) { f.ReadPermission = "sales:view" }, func(f *schema.Field) { f.Updatable = nil },
		func(f *schema.Field) { f.MinLength = &minLength },
		func(f *schema.Field) { f.Default = "invalid code" },
		func(f *schema.Field) { f.Type = "enum"; f.Values = []string{"not a code"} },
	} {
		flag := false
		branch := schema.Field{Type: "string", Required: true, Updatable: &flag}
		change(&branch)
		fields := map[string]schema.Field{"serial": {Type: "sequence", Numbering: &schema.Numbering{Format: "{number}"}}, "branch": branch}
		if err := applyFieldOptions(fields, `{"serial":{"scope":"branch","format":"{scope}-{number}"}}`); err == nil {
			t.Error("accepted invalid scope")
		}
	}
}

func TestNumberingNeedsAnActiveIssuePath(t *testing.T) {
	for _, tc := range []struct {
		name, options string
		valid         bool
	}{
		{"default", ` {} `, true},
		{"no endpoint", ` {"actions":["find","create"]} `, false},
		{"void before issue", ` {"transitions":{"draft":["cancelled"],"issued":[],"cancelled":["issued"]}} `, false},
		{"explicit branches", ` {"transitions":{"draft":["cancelled","issued"],"issued":[],"cancelled":[]}} `, true},
		{"action only", ` {"actions":["create","find"],"customActions":{"issue":{"from":["draft"],"to":["issued"],"permission":"ticket:issue","method":"POST","path":"issue","event":"ISSUED"},"cancel":{"from":["draft"],"to":["cancelled"],"permission":"ticket:cancel","method":"POST","path":"cancel","event":"CANCELLED"}}} `, true},
		{"void only through disabled action", ` {"customActions":{"cancel":{"from":["issued"],"to":["cancelled"],"permission":"ticket:cancel","method":"POST","path":"cancel","event":"CANCELLED"}},"transitions":{"draft":["issued","cancelled"],"issued":[],"cancelled":[]}} `, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := schema.Spec{InitialStatus: "draft", Statuses: []string{"draft", "issued", "cancelled"}, Fields: map[string]schema.Field{"serial": {Type: "sequence", Numbering: &schema.Numbering{ReserveUntil: "issued", VoidOn: "cancelled", Format: "{number}"}}}}
			if err := applyModuleOptions(&m, tc.options); (err == nil) != tc.valid {
				t.Fatal("unexpected result", err)
			}
		})
	}
}
