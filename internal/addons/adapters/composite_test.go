package adapters

import (
	"database/sql"
	"errors"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestDocumentUniqueCombination(t *testing.T) {
	idx := schema.Index{Fields: map[string]schema.IndexDirection{"org": 1, "sku": -1}}
	idx.Options.Unique = true
	m := schema.Module{Key: "product", Spec: schema.Spec{Fields: map[string]schema.Field{"org": {Type: "string"}, "sku": {Type: "string"}}, Indexes: []schema.Index{idx}}}
	for _, driver := range []string{"mysql", "mongodb"} {
		if err := ValidateDocument(m, driver); err != nil {
			t.Fatal(err)
		}
		m.Indexes[0].Options.Unique = false
		if err := ValidateDocument(m, driver); err != nil || len(uniqueCombinations(m)) != 0 {
			t.Fatal("query index rejected or incorrectly treated as unique", err)
		}
		m.Indexes[0].Options.Unique = true
		m.Indexes[0].Options.Sparse = true
		if ValidateDocument(m, driver) == nil {
			t.Fatal("sparse index should be rejected")
		}
		m.Indexes[0].Options.Sparse = false
		m.Fields["sku"] = schema.Field{Type: "string", Array: true}
		if ValidateDocument(m, driver) == nil {
			t.Fatal("array key accepted")
		}
		m.Fields["sku"] = schema.Field{Type: "string"}
	}
	if ValidateDocument(m, "oracle") == nil || ValidateDocument(m, "sqlserver") == nil {
		t.Fatal("unsupported driver")
	}
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = Install(t.Context(), db, "sqlite"); err != nil {
		t.Fatal(err)
	}
	repo := SQL{DB: db, Scope: "demo", Engine: "sqlite", combinations: map[string][][]string{m.Key: uniqueCombinations(m)}}
	save := func(id, org, sku string, rev int) error {
		return repo.Transaction(t.Context(), func(tx app.Tx) error {
			return tx.Save("product", id, rev, app.Record{"org": org, "sku": sku})
		})
	}
	if err = save("a", "B,C", "D", 1); err != nil {
		t.Fatal(err)
	}
	if err = save("b", "B", "C,D", 1); err != nil {
		t.Fatal(err)
	}
	if err = save("b", "B,C", "D", 2); !errors.Is(err, app.ErrConflict) {
		t.Fatal("combination update accepted")
	}
	if err = save("c", "B,C", "D", 1); !errors.Is(err, app.ErrConflict) {
		t.Fatal("combination insert accepted")
	}
	if err = save("a", "B,C", "D", 2); err != nil {
		t.Fatal(err)
	}
}
