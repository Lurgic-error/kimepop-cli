package process

import (
	"encoding/json"
	"testing"
	"time"
)

type terms struct {
	Code  string
	Rates []int
}

func TestEffectiveHistory(t *testing.T) {
	now := instant("2026-01-01T00:00:00Z")
	d := func(i int) time.Time { return now.AddDate(0, 0, i) }
	author := Principal{ID: "writer", Tenant: "tenant", Permissions: []string{"tariff:propose", "tariff:approve"}}
	reviewer := Principal{ID: "reader", Tenant: "tenant", Permissions: []string{"tariff:approve", "tariff:retain"}}
	h := History[terms]{Tenant: "tenant", Resource: "tariff", Keep: 30 * 24 * time.Hour}
	offer := func(date int, from, to int, value terms, replaces int) {
		t.Helper()
		if err := h.Propose(author, d(date), Interval{d(from), d(to)}, value, replaces, "new rates"); err != nil {
			t.Fatal(err)
		}
	}
	a := terms{"A", []int{1}}
	offer(0, 10, 20, a, 0)
	a.Rates[0] = 3
	if _, ok := h.At(d(10), d(1)); ok {
		t.Fatal("draft published")
	}
	if h.Review(author, d(1), true, "ok") == nil {
		t.Fatal("self approval")
	}
	other := reviewer
	other.Tenant = "another"
	if h.Review(other, d(1), true, "ok") == nil {
		t.Fatal("cross tenant")
	}
	if err := h.Review(reviewer, d(1), true, "accepted"); err != nil {
		t.Fatal(err)
	}
	if h.Propose(author, d(2), Interval{d(19), d(25)}, a, 0, "overlap") == nil {
		t.Fatal("overlap")
	}
	offer(2, 20, 30, a, 0)
	if err := h.Review(reviewer, d(3), true, "accepted"); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct{ day, asOf, rate int }{{9, 4, 0}, {10, 0, 0}, {10, 1, 1}, {19, 2, 1}, {20, 2, 0}, {20, 3, 3}, {30, 4, 0}} {
		row, ok := h.At(d(test.day), d(test.asOf))
		if ok != (test.rate != 0) || ok && row.Value.Rates[0] != test.rate {
			t.Fatal(test, row)
		}
		if ok {
			row.Value.Rates[0] = 88
		}
	}
	offer(21, 10, 20, terms{"A", []int{4}}, 1)
	if err := h.Review(reviewer, d(22), true, "correct prior entry"); err != nil {
		t.Fatal(err)
	}
	original, _ := h.At(d(12), d(21))
	corrected, _ := h.At(d(12), d(22))
	if original.Value.Rates[0] != 1 || corrected.Value.Rates[0] != 4 || corrected.Supersedes != 1 {
		t.Fatal("lost history")
	}
	if changed, err := h.Compare(1, 3); err != nil || len(changed) != 1 || changed[0] != "Rates" {
		t.Fatal(changed, err)
	}
	if err := h.Restore(author, d(23), 1, 3, "correction reversed"); err != nil {
		t.Fatal(err)
	}
	if err := h.Review(reviewer, d(24), true, "restored"); err != nil {
		t.Fatal(err)
	}
	restored, ok := h.At(d(11), d(24))
	if !ok || restored.Number != 4 || restored.Source != 1 || restored.Value.Rates[0] != 1 || restored.Reviewer != "reader" {
		t.Fatal(restored)
	}
	if h.Restore(author, d(25), 1, 3, "stale") == nil {
		t.Fatal("superseded target")
	}
	offer(25, 30, 40, a, 0)
	if err := h.Review(reviewer, d(26), false, "denied"); err != nil {
		t.Fatal(err)
	}
	if _, ok := h.At(d(32), d(39)); ok {
		t.Fatal("denied item active")
	}
	raw, _ := json.Marshal(h)
	var saved History[terms]
	if json.Unmarshal(raw, &saved) != nil || len(saved.Decisions) != 5 {
		t.Fatal("missing audit")
	}
	report := AsOf(map[string]History[terms]{"x": saved}, "tenant", d(12), d(24))
	if report["x"].Number != 4 || len(AsOf(map[string]History[terms]{"x": saved}, "other", d(12), d(24))) != 0 {
		t.Fatal(report)
	}
	if saved.Redact(reviewer, d(27), 1, "expired") == nil {
		t.Fatal("premature removal")
	}
	if saved.Redact(author, d(80), 1, "expired") == nil {
		t.Fatal("unprivileged removal")
	}
	if err := saved.Redact(reviewer, d(80), 1, "expired"); err != nil {
		t.Fatal(err)
	}
	if _, ok := saved.At(d(12), d(11)); ok {
		t.Fatal("removed version visible")
	}
	if _, ok := saved.At(d(12), d(35)); !ok {
		t.Fatal("current version lost")
	}
}
