package licensing

import (
	"github.com/Lurgic-error/kimepop-cli/internal/documents"
	"strings"
	"testing"
	"time"
)

func TestLicenceLifecycle(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	var r Register
	if err := r.Submit("L1", "holder", "retail"); err != nil {
		t.Fatal(err)
	}
	if r.Review("L1", "holder", true) == nil || r.Issue("L1", "issuer", "condition", now, now.AddDate(1, 0, 0)) == nil {
		t.Fatal("unreviewed application")
	}
	if r.Review("L1", "reviewer", true) != nil || r.Issue("L1", "issuer", "condition", now, now.AddDate(1, 0, 0)) != nil {
		t.Fatal("issuance")
	}
	proof, image, err := r.Certificate("L1")
	if err != nil || len(image) < 100 || !r.Verify(proof, now) || r.Verify(proof+"x", now) || r.Verify(proof, now.AddDate(1, 0, 0)) {
		t.Fatal("public verification")
	}
	if len(r.Reminders(now.AddDate(0, 11, 15), 30*24*time.Hour)) != 1 {
		t.Fatal("reminder")
	}
	for _, op := range []string{"suspend", "reinstate", "amend", "transfer", "renew", "revoke"} {
		if r.Change("L1", op, "officer", "new", now.AddDate(2, 0, 0)) != nil {
			t.Fatal(op)
		}
		if r.Verify(proof, now) {
			t.Fatal("stale certificate")
		}
	}
	if r.Change("L1", "reinstate", "officer", "", now) == nil {
		t.Fatal("revoked")
	}
}
func TestLicenceDocument(t *testing.T) {
	var r Register
	now := time.Now()
	if r.Submit("REG-1", "vendor", "retail") != nil || r.Review("REG-1", "staff", true) != nil || r.Issue("REG-1", "supervisor", "one site", now, now.AddDate(1, 0, 0)) != nil {
		t.Fatal("issuance")
	}
	op := documents.Operator{Tenant: "west", ID: "supervisor", Grants: []string{"generate"}}
	pdf, err := r.Document("REG-1", op, "west", now)
	if err != nil || !strings.HasPrefix(string(pdf), "%PDF") {
		t.Fatal(err)
	}
	if _, err = r.Document("REG-1", op, "other", now); err == nil {
		t.Fatal("tenant bypass")
	}
	if _, err = r.Document("REG-1", op, "west", now.AddDate(2, 0, 0)); err == nil {
		t.Fatal("expired")
	}
}
