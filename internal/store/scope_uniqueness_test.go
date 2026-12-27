package store_test

import (
	"errors"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestScopedActiveUniqueness(t *testing.T) {
	t.Run("sqlite", func(t *testing.T) { scopedUnique(t, "sqlite", ":memory:") })
	t.Run("postgres", func(t *testing.T) { postgresContract(t, scopedUnique) })
}
func scopedUnique(t *testing.T, driver, dsn string) {
	var m app.Module
	m.Key = "item"
	m.ID = "itemId"
	m.Fields = map[string]schema.Field{"branch": {Type: "string"}, "code": {Type: "string"}}
	idx := schema.Index{Fields: map[string]schema.IndexDirection{"branch": 1, "code": 1}}
	idx.Options.Unique = true
	idx.Options.Partial = map[string]any{"isArchived": false}
	m.Indexes = []schema.Index{idx}
	db, err := store.Open(t.Context(), driver, dsn, []app.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	save := func(id, branch string, revision int, archived bool, want error) {
		t.Helper()
		err := db.Transaction(t.Context(), func(tx app.Tx) error {
			return tx.Save(m.Key, id, revision, app.Record{m.ID: id, "version": revision, "branch": branch, "code": "001", "isArchived": archived})
		})
		if !errors.Is(err, want) {
			t.Fatalf("revision %d got %v want %v", revision, err, want)
		}
	}
	save("a", "north", 1, false, nil)
	save("b", "south", 1, false, nil)
	save("c", "north", 1, false, app.ErrConflict)
	save("a", "north", 2, true, nil)
	save("c", "north", 1, false, nil)
	save("a", "north", 3, false, app.ErrConflict)
}
