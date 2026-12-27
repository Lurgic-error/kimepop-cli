package migration

import (
	"database/sql"
	"encoding/json"
	"io"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestReviewedMaintenanceBindsRowsAndDatabase(t *testing.T) {
	for _, tc := range []string{"projection", "reference", "backfill"} {
		t.Run(tc, func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "local.db")
			t.Setenv("DATABASE_URL", file)
			t.Setenv("KIMEPOP_MIGRATION_BATCH", "1")
			t.Setenv("KIMEPOP_MIGRATION_ACTOR", "")
			spec := schema.Spec{Fields: map[string]schema.Field{"name": {Type: "string"}}}
			args := []string{"repair", "sale"}
			switch tc {
			case "projection":
				spec.Storage = "hybrid"
				spec.Columns = []string{"name"}
			case "reference":
				spec.Fields["source"] = schema.Field{Type: "ref", To: "sale", OnDelete: "unlink"}
				args[1] = "sale.source"
			case "backfill":
				args = []string{"backfill", "sale.category"}
			}
			p := FromModules(t.TempDir(), "billing", "sqlite", false, map[string]schema.Module{"sale": {Key: "sale", ID: "saleId", Spec: spec}})
			run := func(args ...string) {
				t.Helper()
				if err := p.Run(t.Context(), args, false, io.Discard); err != nil {
					t.Fatal(err)
				}
			}
			run("create", "base")
			run("apply")
			db, err := sql.Open("sqlite", file)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			write := func(q string) {
				t.Helper()
				if _, err := db.Exec(q); err != nil {
					t.Fatal(err)
				}
			}
			extra := ""
			if tc == "reference" {
				extra = `,"source":"unavailable"`
			}
			write(`INSERT INTO kp_records(module,id,version,data) VALUES('sale','private-id',1,'{"saleId":"private-id","version":1,"name":"private-value"` + extra + `}')`)
			if tc == "backfill" {
				f := schema.Field{Type: "string", Default: "standard"}
				p.Modules[0].Fields["category"] = f
				run("create", "expand")
				run("apply")
				f.Required = true
				p.Modules[0].Fields["category"] = f
				run("create", "contract")
			}
			inspect := func() string {
				t.Helper()
				var out strings.Builder
				if err := p.ReviewMaintenance(t.Context(), args, "", &out); err != nil {
					t.Fatal(err)
				}
				var plan struct {
					Count    int
					Approval string
				}
				if strings.Contains(out.String(), "private-") || strings.Contains(out.String(), file) || json.Unmarshal([]byte(out.String()), &plan) != nil || plan.Count != 1 || len(plan.Approval) != 64 {
					t.Fatal("incorrect or unredacted maintenance plan")
				}
				return plan.Approval
			}
			code := inspect()
			if tc != "projection" && p.ReviewMaintenance(t.Context(), args, code, io.Discard) == nil {
				t.Fatal("write without named operator")
			}
			t.Setenv("KIMEPOP_MIGRATION_ACTOR", "fixture")
			// Changed bytes in the same record, even without a changed record count or revision.
			write(`UPDATE kp_records SET data=json_set(data,'$.name','edited') WHERE module='sale'`)
			if err = p.ReviewMaintenance(t.Context(), args, code, io.Discard); err == nil || !strings.Contains(err.Error(), "changed") {
				t.Fatal("stale plan accepted", err)
			}
			code = inspect()
			if tc == "projection" {
				write(`INSERT INTO kp_entity_sale SELECT * FROM kp_view_sale`)
				if p.ReviewMaintenance(t.Context(), args, code, io.Discard) == nil {
					t.Fatal("target projection changed without invalidating review")
				}
				write(`DELETE FROM kp_entity_sale`)
			} else {
				var n int
				if db.QueryRow("SELECT count(*) FROM kp_audit").Scan(&n) != nil || n != 0 {
					t.Fatal("unconfirmed change was recorded")
				}
			}
			other := filepath.Join(t.TempDir(), "copy.db")
			if _, err = db.Exec("VACUUM INTO ?", other); err != nil {
				t.Fatal(err)
			}
			t.Setenv("DATABASE_URL", other)
			if p.ReviewMaintenance(t.Context(), args, code, io.Discard) == nil {
				t.Fatal("redirected to database copy")
			}
			t.Setenv("DATABASE_URL", file)
			if err = p.ReviewMaintenance(t.Context(), args, code, io.Discard); err != nil {
				t.Fatal(err)
			}
			if p.ReviewMaintenance(t.Context(), args, code, io.Discard) == nil {
				t.Fatal("stale plan applied twice")
			}
			if tc == "backfill" {
				run("apply")
			}
			run("verify")
			if tc != "projection" {
				var n int
				if db.QueryRow("SELECT count(*) FROM kp_audit WHERE id='private-id'").Scan(&n) != nil || n != 1 {
					t.Fatal("expected one audited write")
				}
			}
		})
	}
}

func TestMaintenanceRejectsOutOfScope(t *testing.T) {
	for _, driver := range []string{"mongodb", "mysql", "sqlserver", "oracle"} {
		p := Project{Driver: driver}
		if err := p.ReviewMaintenance(t.Context(), []string{"maintain"}, "", io.Discard); err == nil || !strings.Contains(err.Error(), "SQLite") {
			t.Fatal(driver, err)
		}
	}
}
