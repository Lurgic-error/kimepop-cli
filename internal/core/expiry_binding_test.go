package core

import (
	"crypto/rand"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestExpiryBindingRequiresOneScheduledRecordAndSignedService(t *testing.T) {
	for _, key := range []string{"KIMEPOP_TENANT_MODE", "TENANT_ID", "SERVICE_PURPOSE"} {
		t.Setenv(key, "")
	}
	a := api{}
	a.auth.Secret = make([]byte, 48)
	if _, err := rand.Read(a.auth.Secret); err != nil {
		t.Fatal(err)
	}
	m := application.Module{Module: schema.Module{Key: "pass", ID: "passId", Spec: schema.Spec{Name: "pass",
		Statuses: []string{"open", "expired"}, Transitions: map[string][]string{"open": {"expired"}, "expired": {}},
		Schedule:       &schema.DeadlineSchedule{Version: 1, ExpireFrom: "open"},
		WorkflowPolicy: &schema.WorkflowPolicy{Version: 1, Guards: []schema.WorkflowGuard{{From: "open", To: "expired", Permission: "pass:expire", AfterMinutes: 1, WithinMinutes: 10}}}}}}
	id, _ := m.ExpiryJob()
	if id == "" {
		t.Fatal("missing timer identity")
	}
	actor := Record{"principalType": "service", "userId": id}
	raw, err := a.auth.Tokens().Sign(actor, []string{"pass:expire", "pass:changeStatus"})
	if err != nil {
		t.Fatal(err)
	}
	req := application.Request{Module: m, Route: schema.Route{Action: "changeStatus"}, Actor: actor, ID: "item"}
	r := httptest.NewRequest("PATCH", "/passes/item/status", nil)
	r.Header.Set("Authorization", "Bearer "+raw)
	if a.bindExpiry(r, &req) == nil {
		t.Fatal("missing job proof accepted")
	}
	stamp := strings.Repeat("e", 64)
	r.Header.Set("X-Kimepop-Expiry", stamp)
	if err := a.bindExpiry(r, &req); err != nil || req.Expiry == nil || req.Expiry.Record != "item" || req.Expiry.Proof != stamp || !req.Expiry.Until.After(time.Now()) {
		t.Fatal("scheduled status request did not bind")
	}
	req.Expiry = nil
	r.Header.Del("Authorization")
	if a.bindExpiry(r, &req) == nil {
		t.Fatal("missing service identity accepted")
	}
	r.Header.Set("Authorization", "Bearer "+raw)
	req.Route.Bulk = true
	if a.bindExpiry(r, &req) == nil {
		t.Fatal("bulk expiry accepted")
	}
	req.Route.Bulk = false
	t.Setenv("TENANT_ID", "bound")
	if a.bindExpiry(r, &req) == nil || req.Expiry != nil {
		t.Fatal("bound database accepted")
	}
}
