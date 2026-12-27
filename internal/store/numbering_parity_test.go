package store_test

import (
	"path/filepath"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestNumberingStartChange(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { numberingStartChange(t, "sqlite", filepath.Join(t.TempDir(), "active.db")) })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, numberingStartChange) })
}

// Reopen the persisted series as a newly generated service would after a
// settings change. Only a genuinely new pattern can use the new start.
func numberingStartChange(t *testing.T, driver, dsn string) {
	allocate := func(id, pattern string, start int64) string {
		t.Helper()
		n := schema.Numbering{Format: pattern, Start: start, Gapless: true}
		var m app.Module
		m.Key, m.ID = "ticket", "ticketId"
		m.Numbers = []string{"serial"}
		m.Fields = map[string]schema.Field{"serial": {Type: "sequence", Numbering: &n}}
		db, err := store.Open(t.Context(), driver, dsn, []app.Module{m})
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		var ref string
		if err = db.Transaction(t.Context(), func(tx app.Tx) error {
			var err error
			ref, err = tx.(app.NumberAllocator).Allocate(m.Key, "serial", id, pattern, "2026-03-01T00:00:00Z", n)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return ref
	}
	if ref := allocate("first", "A-{number}", 7); ref != "A-7" {
		t.Fatalf("initial allocation %q", ref)
	}
	if ref := allocate("second", "A-{number}", 100); ref != "A-8" {
		t.Fatalf("start override skipped an active number: %q", ref)
	}
	if ref := allocate("third", "B-{number}", 100); ref != "B-100" {
		t.Fatalf("new pattern ignored start: %q", ref)
	}
}
