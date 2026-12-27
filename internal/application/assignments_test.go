package application_test

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

func TestAssignmentReview(t *testing.T) {
	a := newAccount(t)
	var p app.AccountPolicy
	if err := json.Unmarshal([]byte(`{"temporaryRoles":{"observer":{"permissions":["sales:read"]},"auditor":{"inherits":["observer"],"permissions":["sales:export"]}},"emergencyRoles":["observer"]}`), &p); err != nil {
		t.Fatal(err)
	}
	a.auth.Accounts = &p
	a.auth.Sessions = a.db
	a.api = a.service(a.db)
	setDelegator := func(status string, version int) {
		t.Helper()
		if err := a.db.Transaction(t.Context(), func(tx app.Tx) error {
			return tx.Save("users", "initiator", version, record{"userId": "initiator", "version": version, "directPermissions": []string{"user:delegate", "sales:read", "sales:export"}, "status": status, "isArchived": false})
		}); err != nil {
			t.Fatal(err)
		}
	}
	setDelegator("active", 1)
	call := func(want bool, actor, operation string, input record, grants ...string) record {
		t.Helper()
		res, err := a.api.Authenticate(t.Context(), app.AuthRequest{Actor: record{"userId": actor}, Operation: operation, Grants: grants, Now: a.now, Input: input})
		if (err == nil) != want {
			t.Fatalf("%s: %v, want success %t", operation, err, want)
		}
		return res
	}
	check := func(expected ...string) {
		t.Helper()
		claims, grants, err := a.auth.Tokens().Verify(a.login(t)["accessToken"].(string))
		if err != nil {
			t.Fatal(err)
		}
		_, grants, err = a.auth.SessionPrincipal(t.Context(), claims, grants, a.now)
		if err != nil {
			t.Fatal(err)
		}
		for _, perm := range []string{"sales:read", "sales:export"} {
			if slices.Contains(grants, perm) != slices.Contains(expected, perm) {
				t.Fatal("incorrect permission", perm)
			}
		}
	}
	req := record{"userId": "u", "role": "auditor", "reason": "CASE-382", "from": a.now.Add(time.Minute).Format(time.RFC3339), "until": a.now.Add(2 * time.Hour).Format(time.RFC3339)}
	call(false, "initiator", "delegate", req, "user:delegate", "sales:export")
	d := call(true, "initiator", "delegate", req, "user:delegate", "sales:read", "sales:export")
	review := record{"userId": "u", "assignmentId": d["assignmentId"]}
	check()
	call(false, "initiator", "approve-grant", review, "*")
	call(false, "u", "approve-grant", review, "*")
	call(false, "reviewer", "approve-grant", review, "sales:read")
	call(true, "reviewer", "approve-grant", review, "user:approveGrant")
	call(false, "reviewer", "approve-grant", review, "user:approveGrant")
	check()
	a.now = a.now.Add(2 * time.Minute)
	check("sales:read", "sales:export")
	setDelegator("suspended", 2)
	check()
	setDelegator("active", 3)
	call(false, "u", "review-access", review)
	view := call(true, "reviewer", "review-access", review, "user:reviewAccess")
	if len(view["assignments"].([]record)) != 1 {
		t.Fatal("missing assignment")
	}
	a.now = a.now.Add(3 * time.Hour)
	check()
	call(false, "u", "emergency-access", record{"role": "observer"}, "user:emergencyAccess")
	call(false, "u", "emergency-access", record{"role": "auditor", "reason": "CASE-100"}, "user:emergencyAccess")
	d = call(true, "u", "emergency-access", record{"role": "observer", "reason": "CASE-100"}, "user:emergencyAccess")
	check("sales:read")
	review["assignmentId"] = d["assignmentId"]
	call(true, "reviewer", "revoke-grant", review, "user:revokeGrant")
	check()
	for _, config := range []string{`{"temporaryRoles":{"a":{"inherits":["b"]},"b":{"inherits":["a"]}}}`, `{"temporaryRoles":{"a":{"permissions":["*"]}}}`, `{"temporaryRoles":{"a":{"permissions":["user:approveGrant"]}}}`, `{"emergencyRoles":["missing"]}`} {
		var p app.AccountPolicy
		if json.Unmarshal([]byte(config), &p) == nil && p.Valid() {
			t.Fatal("accepted unsafe role graph")
		}
	}
}

func TestPeriodicReview(t *testing.T) {
	a := newAccount(t)
	var p app.AccountPolicy
	if err := json.Unmarshal([]byte(`{"reviewDays":1,"temporaryRoles":{"reader":{"permissions":["sales:read"]}}}`), &p); err != nil {
		t.Fatal(err)
	}
	a.auth.Accounts, a.auth.Sessions = &p, a.db
	a.api = a.service(a.db)
	if err := a.db.Transaction(t.Context(), func(tx app.Tx) error {
		return tx.Save("users", "owner", 1, record{"userId": "owner", "version": 1, "status": "active", "directPermissions": []string{"user:delegate", "sales:read"}})
	}); err != nil {
		t.Fatal(err)
	}
	input := record{"userId": "u", "reason": "CASE-001", "role": "reader", "from": a.now.Format(time.RFC3339Nano), "until": a.now.Add(60 * time.Hour).Format(time.RFC3339Nano)}
	do := func(want bool, who, op string, grants ...string) record {
		t.Helper()
		result, err := a.api.Authenticate(t.Context(), app.AuthRequest{Actor: record{"userId": who}, Operation: op, Now: a.now, Grants: grants, Input: input})
		if (err == nil) != want {
			t.Fatalf("%s success should be %v, got %v", op, want, err)
		}
		return result
	}
	input["assignmentId"] = do(true, "owner", "delegate", "user:delegate", "sales:read")["assignmentId"]
	do(true, "approver", "approve-grant", "user:approveGrant")
	check := func(want bool) {
		t.Helper()
		claims, g, err := a.auth.Tokens().Verify(a.login(t)["accessToken"].(string))
		if err != nil {
			t.Fatal(err)
		}
		_, g, err = a.auth.SessionPrincipal(t.Context(), claims, g, a.now)
		if err != nil || slices.Contains(g, "sales:read") != want {
			t.Fatalf("grant active should be %v, err %v", want, err)
		}
	}
	check(true)
	a.now = a.now.Add(24 * time.Hour)
	check(false)
	r := do(true, "reviewer", "review-access", "user:reviewAccess")["assignments"].([]record)[0]
	if r["reviewDue"] != true || r["reviewBy"] != a.now.Format(time.RFC3339Nano) {
		t.Fatal("missing deadline")
	}
	for _, who := range []string{"owner", "u"} {
		do(false, who, "renew-grant", "user:renewGrant")
	}
	do(false, "reviewer", "renew-grant", "user:reviewAccess")
	input["reason"] = ""
	do(false, "reviewer", "renew-grant", "user:renewGrant")
	input["reason"] = "TICKET-2"
	do(true, "reviewer", "renew-grant", "user:renewGrant")
	check(true)
	a.now = a.now.Add(24 * time.Hour)
	check(false)
	do(true, "reviewer", "renew-grant", "user:renewGrant")
	a.now = a.now.Add(12 * time.Hour)
	check(false)
	do(false, "reviewer", "renew-grant", "user:renewGrant")
	for _, config := range []string{`{"reviewDays":-1}`, `{"reviewDays":91}`} {
		if json.Unmarshal([]byte(config), &p) == nil && p.Valid() {
			t.Fatal("accepted invalid period")
		}
	}
}
