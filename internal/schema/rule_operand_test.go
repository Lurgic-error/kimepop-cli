package schema

import "testing"

func TestRestrictedRuleOperands(t *testing.T) {
	m := timedReview()
	for _, f := range []Field{
		{Type: "string", ReadPermission: "case:private"},
		{Type: "string", WritePermission: "case:internal"},
		{Type: "string", Mask: "last4"},
	} {
		m.Fields["title"] = f
		for _, name := range []string{"title", "@previous.title", "@input.title"} {
			if _, ok := m.ruleFact(name); ok {
				t.Errorf("accepted restricted %s", name)
			}
		}
	}
	disabled := false
	for _, f := range []Field{
		{Type: "ref", To: "claim", Check: &disabled},
		{Type: "ref", To: "claim", Array: true},
		{Type: "ref", To: "claim", ReadPermission: "case:private"},
		{Type: "ref", To: "claim", ExternalContract: "external"},
		{Type: "ref", To: "claim", Internal: true},
	} {
		m.Fields["prior"] = f
		if _, ok := m.ruleFact("@related.prior.status"); ok {
			t.Error("accepted unsupported link")
		}
	}
}
