package store

import (
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"strings"
	"testing"
)

func TestExistingReadProjection(t *testing.T) {
	disabled := false
	m := schema.Module{Key: "depot", ID: "depotId", Spec: schema.Spec{Name: "depot", Actions: []string{"list", "find"}, Bulk: &disabled, Fields: map[string]schema.Field{"name": {Type: "string", Required: true}}, ExistingTable: &schema.ExistingTable{Schema: "archive", Table: "stores", ID: "key", Version: "revision", Columns: map[string]string{"name": "caption"}}}}
	if _, _, err := projectionFor(m, false); err == nil {
		t.Fatal("non-PostgreSQL adapter")
	}
	p, ddl, err := projectionFor(m, true)
	if err != nil || len(ddl) > 0 || !strings.Contains(p.mapped, `FROM ONLY "archive"."stores"`) {
		t.Fatal("invalid projection", err)
	}
	tx := transaction{projections: map[string]projection{"depot": p}}
	if tx.source("depot") != p.mapped || tx.SaveCopies("depot", "a", 1, nil) == nil || tx.Delete("depot", "a", 1) == nil {
		t.Fatal("unprotected projection")
	}
	modules := []app.Module{{Module: m}}
	before, err := SchemaSignature(t.Context(), modules, true, false)
	if err != nil {
		t.Fatal(err)
	}
	m.ExistingTable.Table = "different"
	after, err := SchemaSignature(t.Context(), modules, true, false)
	if err != nil || before == after {
		t.Fatal("mapping change did not invalidate a reviewed schema", err)
	}
}
