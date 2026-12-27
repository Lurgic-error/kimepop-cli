package analytics

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestScopedMutations(t *testing.T) {
	rows := []Row{{"claimId": "b", "version": 2, "quantity": 1}, {"claimId": "a", "version": 1.0, "quantity": 2}}
	source := Query(rows, "claimId", "version", "quantity", "status")
	patch := Row{"quantity": 9}
	m, err := source.OrderBy("claimId").BulkUpdate("claimId", map[string]Row{"b": patch, "a": {"quantity": 4}})
	patch["quantity"] = 100
	b, _ := json.Marshal(m)
	if err != nil || string(b) != `{"op":"update","queryBatch":[{"claimId":"a","quantity":4,"version":1},{"claimId":"b","quantity":9,"version":2}]}` {
		t.Fatal(string(b), err)
	}
	u, err := source.Update("claimId", Row{"quantity": 5})
	if err != nil || u.Items[1]["quantity"] != 5 {
		t.Fatal(err)
	}
	a, err := source.Archive("claimId", " Done ")
	if err != nil || a.Reason != "Done" || a.Action != "archive" || len(a.Items[0]) != 2 {
		t.Fatal(err)
	}
	if _, err = source.Restore("claimId"); err != nil {
		t.Fatal(err)
	}
	if _, err = source.Delete("claimId", " "); err == nil {
		t.Fatal("missing reason")
	}
	if _, err = source.BulkUpdate("claimId", map[string]Row{"a": patch, "other": patch}); err == nil {
		t.Fatal("substitution")
	}
	for _, bad := range []Row{{}, {"hidden": 1}, {"status": "approved"}, {"version": 1}, {"claimId": "x"}} {
		if _, err = source.Update("claimId", bad); err == nil {
			t.Fatal("accepted", bad)
		}
	}
	for _, v := range []any{nil, 0, -1, 1.5, "1", 9007199254740992.0} {
		if _, err = Query([]Row{{"claimId": "a", "version": v}}, "claimId", "version").Delete("claimId", "test"); err == nil {
			t.Fatal("invalid version", v)
		}
	}
	if _, err = Query([]Row{rows[0], rows[0]}, "claimId", "version").Restore("claimId"); err == nil {
		t.Fatal("duplicate")
	}
	if _, err = source.Archive("claimId", strings.Repeat("a", 1001)); err == nil {
		t.Fatal("overlong reason")
	}
}
