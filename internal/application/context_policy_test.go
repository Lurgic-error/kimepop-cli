package application

import (
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestContextWindowAndIndependence(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	p := &schema.ContextPolicy{Version: 1, Tenant: "a", Organization: "b", Rules: []schema.ContextRule{
		{Name: "review", Actions: []string{"decide"}, Effect: "allow", Subject: "independent", Role: "officer", Purpose: "check", From: start.Format(time.RFC3339), Until: start.Add(time.Minute).Format(time.RFC3339)},
		{Name: "suspended", Actions: []string{"decide"}, Effect: "deny", Subject: "any", Role: "suspended"},
	}}
	var m Module
	m.ContextPolicy = p
	actor := Record{"userId": "reviewer", "principalType": "human"}
	row := Record{"createdBy": Record{"userId": "maker"}, "lastModifiedBy": Record{"userId": "editor"}}
	grants := []string{"role:officer", "purpose:check", "tenant:a", "organization:b"}
	check := func(want bool, at time.Time, g []string) {
		t.Helper()
		if d := ExplainContext(m, actor, g, "decide", row, at); d.Allowed != want {
			t.Errorf("allowed %v, reason %s", d.Allowed, d.Reason)
		}
	}
	check(true, start, grants)
	check(false, start.Add(-time.Nanosecond), grants)
	check(false, start.Add(time.Minute), grants)
	check(false, start, append(grants, "role:suspended"))
	check(false, start, append(grants, "organization:c"))
	check(false, start, []string{"*"})
	actor["principalType"] = "service"
	check(false, start, grants)
	actor["principalType"] = "human"
	for _, id := range []string{"maker", "editor", ""} {
		actor["userId"] = id
		check(false, start, grants)
	}
	actor["userId"] = "reviewer"
	actor["tenantId"] = "other"
	check(false, start, grants)
	delete(actor, "tenantId")
	actor["purpose"] = "other"
	check(false, start, grants)
	delete(actor, "purpose")
	check(true, start, grants)
}
