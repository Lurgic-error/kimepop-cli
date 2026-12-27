package schema

import (
	"encoding/json"
	"testing"
)

func TestTierCharge(t *testing.T) {
	const raw = `{"op":"tierCharge","version":1,"rounding":"halfUp","args":["amount","currency","unit"],"rate":{"currency":"USD","unit":"item","effective":"2025-01-01","bands":[{"from":"0","bps":750},{"from":"20","bps":500}]}}`
	var c Formula
	if err := json.Unmarshal([]byte(raw), &c); err != nil {
		t.Fatal(err)
	}
	var m Module
	f := Field{Type: "decimal", Precision: 8, Scale: 2, Computed: &c}
	m.Fields = map[string]Field{"fee": f, "amount": {Type: "decimal"}, "currency": {Type: "string"}, "unit": {Type: "string"}}
	if _, err := m.DerivedOrder(); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ amount, currency, unit, stamp, want string }{
		{"19.99", "USD", "item", "2025-01-01T00:00:00Z", "1.50"},
		{"20.00", "USD", "item", "2025-01-01T00:00:00Z", "1.00"},
		{"-1", "USD", "item", "2025-01-01T00:00:00Z", ""},
		{"1", "EUR", "item", "2025-01-01T00:00:00Z", ""},
		{"1", "USD", "kg", "2025-01-01T00:00:00Z", ""},
		{"1", "USD", "item", "2024-12-31T23:59:59Z", ""},
		{"123456789", "USD", "item", "2025-03-01T01:00:00Z", ""},
	} {
		got, err := f.Calculate(map[string]any{"amount": tc.amount, "currency": tc.currency, "unit": tc.unit, "createdAt": tc.stamp})
		if got != tc.want || (err == nil) != (tc.want != "") {
			t.Errorf("%v got %q %v", tc, got, err)
		}
	}
	var bad Formula
	for _, invalid := range []string{`{"currency":"USD","unit":"item","effective":"2025-01-01","bands":[{"from":"1","bps":750}]}`, `{"currency":"USD","unit":"item","effective":"2025-01-01","bands":[{"from":"0","bps":750},{"from":"0.00","bps":300}]}`} {
		if err := json.Unmarshal([]byte(`{"op":"tierCharge","version":1,"args":["amount","currency","unit"],"rate":`+invalid+`}`), &bad); err != nil {
			t.Fatal(err)
		}
		f.Computed = &bad
		m.Fields["fee"] = f
		if _, err := m.DerivedOrder(); err == nil {
			t.Error("unsafe rate schedule")
		}
	}
}

func TestReconcileAfterFinalRounding(t *testing.T) {
	const raw = `{"op":"tierCharge","version":1,"rounding":"halfUp","args":["amount","currency","unit","declared"],"rate":{"currency":"USD","unit":"item","effective":"2025-01-01","tolerance":"0.01","bands":[{"from":"0","bps":750}]}}`
	var c Formula
	if err := json.Unmarshal([]byte(raw), &c); err != nil {
		t.Fatal(err)
	}
	f := Field{Type: "decimal", Precision: 8, Scale: 2, Computed: &c}
	var m Module
	m.Fields = map[string]Field{"fee": f, "amount": {Type: "decimal"}, "currency": {Type: "string"}, "unit": {Type: "string"}, "declared": {Type: "decimal"}}
	if _, err := m.DerivedOrder(); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		declared any
		ok       bool
	}{{"1.49", true}, {"1.51", true}, {"1.48", false}, {"1.52", false}, {"1.50", true}, {"-1.50", false}, {nil, false}} {
		got, err := f.Calculate(map[string]any{"amount": "19.99", "unit": "item", "currency": "USD", "declared": tc.declared, "createdAt": "2025-01-01T00:00:00Z"})
		if (err == nil) != tc.ok || tc.ok && got != "1.50" {
			t.Errorf("declared %v got %q %v", tc.declared, got, err)
		}
	}
	for _, key := range []string{"amount", "fee", "unit", "unknown"} {
		c.Args[3] = key
		if _, err := m.DerivedOrder(); err == nil {
			t.Errorf("accepted invalid operand %q", key)
		}
	}
}

func TestRateProvenance(t *testing.T) {
	for _, tc := range []struct {
		terms string
		ok    bool
	}{
		{"", true}, {`,"origin":"fictional"`, true}, {`,"origin":"external","authority":"Example Council","reference":"Example-001"`, true},
		{`,"origin":"approved"`, false}, {`,"origin":"external"`, false}, {`,"origin":"external","reference":"Example-001"`, false},
		{`,"origin":"external","authority":"Example Council","reference":"  "`, false},
		{`,"origin":"fictional","authority":"Example Council"`, false},
	} {
		var r TierRate
		if err := json.Unmarshal([]byte(`{"currency":"USD","unit":"item","effective":"2025-01-01","bands":[{"from":"0","bps":750}]`+tc.terms+"}"), &r); err != nil {
			t.Fatal(err)
		}
		if r.Valid() != tc.ok {
			t.Error(tc.terms)
		}
	}
}
