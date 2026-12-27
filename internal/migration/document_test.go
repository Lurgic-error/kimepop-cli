package migration

import (
	"bytes"
	"database/sql"
	"io"
	"os"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/addons/adapters"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestDocumentContractLifecycle(t *testing.T) {
	ctx := t.Context()
	p := FromModules(t.TempDir(), "orders", "mysql", false, map[string]schema.Module{"ticket": {Key: "ticket", ID: "ticketId", Spec: schema.Spec{Fields: map[string]schema.Field{"name": {Type: "string", Required: true}}}}})
	db, err := sql.Open("sqlite", t.TempDir()+"/documents.sqlite")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if err = adapters.Install(ctx, db, "mysql"); err != nil {
		t.Fatal(err)
	}
	repo := adapters.SQL{DB: db, Scope: p.Name, Engine: p.Driver}
	var history []revision
	create := func(name string) {
		t.Helper()
		if err := p.Run(ctx, []string{"create", name}, false, io.Discard); err != nil {
			t.Fatal(err)
		}
		root, e := os.OpenRoot(p.Root)
		if e != nil {
			t.Fatal(e)
		}
		defer root.Close()
		history, e = readHistory(root)
		if e != nil {
			t.Fatal(e)
		}
	}
	run := func(want bool, op string) string {
		t.Helper()
		var b bytes.Buffer
		err := repo.Transaction(ctx, func(tx app.Tx) error { return p.reviseDocuments(tx, history, op, &b) })
		if (err == nil) != want {
			t.Fatalf("operation %s expected %t, got %v", op, want, err)
		}
		return b.String()
	}
	start := func(want bool) {
		t.Helper()
		if err := adapters.CheckSchema(ctx, repo, p.Modules); (err == nil) != want {
			t.Fatalf("startup expected %t got %v", want, err)
		}
	}
	save := func(v int, fields app.Record) {
		t.Helper()
		fields["version"] = v
		fields["ticketId"] = "one"
		if err := repo.Transaction(ctx, func(tx app.Tx) error { return tx.Save("ticket", "one", v, fields) }); err != nil {
			t.Fatal(err)
		}
	}
	start(true)
	create("baseline")
	save(1, app.Record{})
	run(false, "check")
	run(false, "apply")
	if !strings.Contains(run(true, "status"), "pending") {
		t.Fatal("premature registration")
	}
	save(2, app.Record{"name": "first"})
	if !strings.Contains(run(true, "check"), "checked 1") {
		t.Fatal("missing check")
	}
	if !strings.Contains(run(true, "status"), "pending") {
		t.Fatal("preflight wrote data")
	}
	run(true, "apply")
	run(true, "apply")
	run(true, "verify")
	start(true)
	run(false, "rollback")
	p.Modules[0].Fields["sku"] = schema.Field{Type: "string"}
	create("sku")
	start(false)
	run(false, "verify")
	run(true, "apply")
	start(true)
	run(true, "rollback-check")
	run(true, "verify")
	run(true, "rollback")
	start(false)
	if !strings.Contains(run(true, "status"), "pending") {
		t.Fatal("missing pending version")
	}
	run(true, "apply")
	save(3, app.Record{"name": "second", "sku": "live"})
	run(false, "rollback-check")
	run(false, "rollback")
	run(true, "verify")
	history[1].hash = strings.Repeat("f", 64)
	run(false, "status")
}
