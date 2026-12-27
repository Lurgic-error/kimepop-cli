package ledger

import (
	"testing"
	"time"
)

func TestIndependentLedger(t *testing.T) {
	var book Book
	jan := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if err := book.Open(Period{"2026", "jan", jan, jan.AddDate(0, 1, 0)}, []string{"bank", "fees"}); err != nil {
		t.Fatal(err)
	}
	if err := book.Allocate("registry", "TZS", 500); err != nil {
		t.Fatal(err)
	}
	if book.Commit("registry", "TZS", 200) != nil || book.Commit("registry", "TZS", 400) == nil {
		t.Fatal("overspend")
	}
	j := Journal{ID: "one", At: jan, Centre: "registry", Currency: "TZS", Maker: "clerk", Lines: []Line{{"bank", 200}, {"fees", -200}}}
	if book.Post(j, "clerk") == nil || book.Post(j, "") == nil {
		t.Fatal("self approval")
	}
	j.Lines[0].Minor = 150
	if book.Post(j, "auditor") == nil {
		t.Fatal("unbalanced")
	}
	j.Lines[0].Minor = 200
	if err := book.Post(j, "auditor"); err != nil {
		t.Fatal(err)
	}
	if book.Post(j, "auditor") == nil || book.Budget("registry", "TZS").Spent != 200 || !book.Reconcile("TZS", map[string]int64{"bank": 200, "fees": -200}) {
		t.Fatal(book.Report("TZS"))
	}
	if book.Reverse("one", "two", "clerk", "clerk", jan) == nil || book.Reverse("one", "two", "clerk", "supervisor", jan) != nil || book.Report("TZS")["bank"] != 0 {
		t.Fatal("reversal")
	}
	if book.Close("jan") != nil || book.Post(Journal{ID: "late", At: jan, Centre: "registry", Currency: "TZS", Maker: "clerk", Lines: j.Lines}, "supervisor") == nil {
		t.Fatal("closed period")
	}
	if book.Rate("USD", "TZS", jan, 2600, 1) != nil || book.Rate("USD", "TZS", jan.Add(time.Hour), 2700, 1) != nil {
		t.Fatal("rate")
	}
	if value, err := book.Convert(2, "USD", "TZS", jan); err != nil || value != 5200 {
		t.Fatal(value, err)
	}
	if _, err := book.Convert(2, "USD", "TZS", jan.Add(-time.Second)); err == nil {
		t.Fatal("stale currency")
	}
}
