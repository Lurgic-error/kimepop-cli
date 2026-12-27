package payments

import (
	"context"
	"slices"
	"testing"
	"time"
)

func TestBilling(t *testing.T) {
	at := time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC)
	bill, err := Issue("invoice", "TZS", at, []Fee{{at, 10000, 1800}, {at.Add(time.Hour), 20000, 900}})
	if err != nil || bill.Amount != 11800 || bill.Outstanding() != 11800 {
		t.Fatal(err, bill)
	}
	if _, err = Issue("invoice", "TZS", at, []Fee{{at.Add(time.Hour), 50, 0}}); err == nil {
		t.Error("future fee")
	}
	for _, kind := range []string{"mobile", "bank", "government"} {
		var events []string
		p := Adapter{Rail: kind, Exchange: func(_ context.Context, op string, o Order) (Order, error) {
			events = append(events, op)
			o.Paid = op == "status"
			return o, nil
		}}
		req := Request{Reference: kind, Invoice: "invoice", Currency: "TZS", Amount: 6000}
		order, err := bill.Request(t.Context(), p, req)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := bill.Apply(t.Context(), p, order, false); err == nil {
			t.Fatal("unauthenticated callback")
		}
		receipt, err := bill.Apply(t.Context(), p, order, true)
		if err != nil || receipt.Reference != kind || receipt.Amount != 6000 {
			t.Fatal(receipt, err)
		}
		if _, err = bill.Apply(t.Context(), p, order, true); err == nil {
			t.Error("duplicate payment")
		}
		if !slices.Equal(events, []string{"order", "status"}) {
			t.Fatal(events)
		}
		if kind == "mobile" && bill.Outstanding() != 5800 {
			t.Fatal("partial")
		}
	}
	if bill.Report().Excess != 6200 || bill.Outstanding() != 0 {
		t.Fatal(bill.Report())
	}
	if bill.Adjust("mobile", "refund", "", 6000) == nil || bill.Adjust("mobile", "refund", "finance", 200) != nil || bill.Adjust("mobile", "refund", "finance", 6000) == nil {
		t.Fatal("refund bounds")
	}
	if err = bill.Adjust("bank", "reversal", "reviewer", 6000); err != nil {
		t.Fatal(err)
	}
	if bill.Report().Net != 11800 || len(bill.History()) != 5 || !bill.Reconcile(map[string]int64{"mobile": 5800, "bank": 0, "government": 6000}) || bill.Reconcile(nil) {
		t.Fatal(bill.Report())
	}
}
