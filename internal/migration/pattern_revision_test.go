package migration

import (
	"bytes"
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestReviewedTextPatternRevision(t *testing.T) {
	ctx := context.Background()
	location := filepath.Join(t.TempDir(), "catalog.db")
	t.Setenv("DATABASE_URL", location)
	fields := map[string]schema.Field{"sku": {Type: "string", Required: true}, "note": {Type: "text", Pattern: "^[A-Za-z0-9]+$"}}
	p := FromModules(t.TempDir(), "catalog", "sqlite", false, map[string]schema.Module{"item": {Key: "item", ID: "itemId", Spec: schema.Spec{Fields: fields}}})
	var output bytes.Buffer
	run := func(ok bool, args ...string) {
		t.Helper()
		output.Reset()
		err := p.Run(ctx, args, false, &output)
		if (err == nil) != ok {
			t.Fatalf("%v expected success %t, got %v", args, ok, err)
		}
		if !ok && !strings.Contains(err.Error(), "backfill required for item.sku") {
			t.Fatalf("expected a field-specific preflight error, got %v", err)
		}
	}
	run(true, "create", "baseline")
	run(true, "apply")
	db, err := sql.Open("sqlite", location)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(query string) {
		t.Helper()
		if _, err := db.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO kp_records VALUES ('item','one',1,'{"itemId":"one","sku":"ABC","note":"draft","version":1}'),('item','two',1,'{"itemId":"two","sku":"123","note":"valid","isArchived":true,"version":1}')`)
	fields["sku"] = schema.Field{Type: "string", Required: true, Pattern: "^[A-Z0-9_-]+$"}
	fields["note"] = schema.Field{Type: "text", Pattern: "^[A-Za-z]+$"}
	run(true, "diff")
	if !strings.Contains(output.String(), "require item.sku") || !strings.Contains(output.String(), "require item.note") {
		t.Fatal("missing validator changes")
	}
	run(true, "check")
	run(true, "create", "codes")
	run(true, "apply")
	run(true, "verify")
	fields["sku"] = schema.Field{Type: "string", Required: true, Pattern: "^[A-Za-z]+$"}
	fields["note"] = schema.Field{Type: "text"}
	run(false, "check")
	run(true, "create", "letters")
	run(false, "apply")
	var count int
	if err := db.QueryRow("SELECT count(*) FROM kp_migrations").Scan(&count); err != nil || count != 2 {
		t.Fatal("failed revision changed applied history", err, count)
	}
	exec(`UPDATE kp_records SET data=json_set(data,'$.sku','XYZ') WHERE id='two'`)
	run(true, "check")
	exec(`UPDATE kp_records SET data=json_set(data,'$.sku','123') WHERE id='one'`)
	run(false, "apply")
	exec(`UPDATE kp_records SET data=json_set(data,'$.sku','ABC') WHERE id='one'`)
	run(true, "apply")
	run(true, "verify")
}

func TestPatternRevisionScope(t *testing.T) {
	for _, driver := range []string{"sqlite", "postgres", "mysql", "mongodb"} {
		t.Run(driver, func(t *testing.T) {
			fields := map[string]schema.Field{"sku": {Type: "string", Pattern: "^[A-Z0-9_-]+$"}}
			p := FromModules(t.TempDir(), "catalog", driver, false, map[string]schema.Module{"item": {Key: "item", ID: "itemId", Spec: schema.Spec{Fields: fields}}})
			var output bytes.Buffer
			run := func(args ...string) error {
				output.Reset()
				return p.Run(context.Background(), args, false, &output)
			}
			if err := run("create", "baseline"); err != nil {
				t.Fatal(err)
			}
			for _, invalid := range []schema.Field{
				{Type: "integer"}, {Type: "string", Pattern: "^undeclared$"},
				{Type: "string", Pattern: "^[0-9]+$", Array: true},
				{Type: "string", Pattern: "^[0-9]+$", ReadPermission: "item:secret"},
				{Type: "string", Pattern: "^[0-9]+$", Immutable: true},
				{Type: "string", Pattern: "^[0-9]+$", Validator: "source"},
			} {
				fields["sku"] = invalid
				if err := run("diff"); err == nil {
					t.Fatal("accepted incompatible declaration", invalid)
				}
			}
			min := 2
			fields["sku"] = schema.Field{Type: "string", Pattern: "^[0-9]+$", MinLength: &min, Default: "41"}
			if err := run("diff"); err != nil || !strings.Contains(output.String(), "require item.sku") {
				t.Fatal("public rule change blocked", err)
			}
		})
	}
}
