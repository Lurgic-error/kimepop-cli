package application

import (
	"encoding/json"
	"testing"
)

func TestReceiptTagRoundTrip(t *testing.T) {
	type detail struct {
		Version int    `json:"version"`
		Action  string `json:"action"`
	}
	sent := Record{"metadata": Record{"decision": detail{2, "approved"}}}
	saved := Record{"metadata": Record{"decision": Record{"action": "approved", "version": float64(2)}}}
	if receiptTag(sent) == "" || receiptTag(sent) != receiptTag(saved) {
		t.Fatal("the stored decision must replay after JSON decoding")
	}
	if receiptTag(Record{"amount": json.Number("9007199254740992")}) == receiptTag(Record{"amount": json.Number("9007199254740993")}) {
		t.Fatal("receipt hash lost numeric precision")
	}
}
