package migration

import (
	"errors"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"strings"
	"testing"
)

func TestNumberBackfillDocumentDrivers(t *testing.T) {
	for _, driver := range []string{"mysql", "mongodb"} {
		n := &schema.Numbering{Format: "T-{number}", Width: 3, Start: 1, Gapless: true}
		p := FromModules(t.TempDir(), "ledger", driver, false, map[string]schema.Module{"ticket": {Key: "ticket", ID: "ticketId", Numbers: []string{"serial"}, Spec: schema.Spec{Fields: map[string]schema.Field{"serial": {Type: "sequence", Numbering: n}}}}})
		t.Setenv("DATABASE_URL", "invalid-fixture-dsn")
		check := func() error { _, e := p.BackfillNumbers(t.Context(), "ticket.serial", ""); return e }
		if err := check(); err == nil || !strings.Contains(err.Error(), "database") || strings.Contains(err.Error(), "invalid-fixture-dsn") {
			t.Errorf("%s did not safely verify document connection", driver)
		}
		p.Enterprise = true
		if err := check(); err == nil || !strings.Contains(err.Error(), "scope") {
			t.Errorf("%s failed to reject tenant scope", driver)
		}
		p.Enterprise = false
		t.Setenv("KIMEPOP_MIGRATION_ACTOR", "")
		if _, err := p.BackfillNumbers(t.Context(), "ticket.serial", strings.Repeat("a", 64)); err == nil || !strings.Contains(err.Error(), "ACTOR") {
			t.Fatal(errors.New("missing actor accepted"))
		}
	}
}
