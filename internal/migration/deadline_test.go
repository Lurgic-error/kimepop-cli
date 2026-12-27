package migration

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/dispatch"
	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestDeadlineWorkerMigrations(t *testing.T) {
	for _, mode := range []string{"new", "prior", "legacy", "legacy queue", "live legacy", "altered", "drift", "trigger"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			dsn := filepath.Join(t.TempDir(), "test.db")
			t.Setenv("DATABASE_URL", dsn)
			project := FromModules(t.TempDir(), "example", "sqlite", false, map[string]schema.Module{
				"claim": {Key: "claim", ID: "claimId", Spec: schema.Spec{Fields: map[string]schema.Field{"name": {Type: "string"}}}},
			})
			run := func(success bool, args ...string) string {
				t.Helper()
				var buf bytes.Buffer
				err := project.Run(ctx, args, false, &buf)
				if (err == nil) != success {
					t.Fatalf("%v success=%v error=%v", args, success, err)
				}
				return buf.String()
			}
			db, err := sql.Open("sqlite", dsn)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			exec := func(text string, args ...any) {
				t.Helper()
				if _, err := db.Exec(text, args...); err != nil {
					t.Fatal(err)
				}
			}
			id := "deadline-" + strings.Repeat("a", 64) + "-v1"
			done := jobs.State{Spec: jobs.Spec{ID: id, Kind: "deadlines", Tries: 1}, Status: "cancelled"}
			if mode == "live legacy" {
				done.Status = "waiting"
			}
			payload, err := json.Marshal(jobs.Snapshot{id: done})
			if err != nil {
				t.Fatal(err)
			}
			install := func() {
				t.Helper()
				if err := store.InstallJobs(ctx, db); err != nil {
					t.Fatal(err)
				}
				exec("INSERT INTO kp_job_queue VALUES ('workflow-checks',3,?)", string(payload))
				if mode != "legacy queue" {
					if err := dispatch.InstallDeadlineReceipts(ctx, db); err != nil {
						t.Fatal(err)
					}
					exec("INSERT INTO kp_deadline_receipts VALUES (?, 'confirmed',2,'Notice-1')", strings.Repeat("1", 64))
				}
			}
			if mode == "prior" {
				install()
			}
			run(true, "create", "baseline")
			run(true, "apply")
			run(true, "verify")
			original, err := os.ReadFile(filepath.Join(project.Root, "migrations", "000001-baseline.json"))
			if err != nil {
				t.Fatal(err)
			}
			if mode != "new" && mode != "prior" {
				install()
			}
			if mode == "altered" {
				exec("ALTER TABLE kp_job_queue ADD COLUMN extra TEXT")
			}
			if mode == "drift" {
				exec("CREATE TABLE kp_other (id text)")
			}
			if mode == "trigger" {
				exec("CREATE TRIGGER unexpected AFTER INSERT ON kp_job_queue BEGIN SELECT 1; END")
			}
			project.Modules[0].Schedule = &schema.DeadlineSchedule{Version: 2, First: "2026-01-01T00:00:00Z", Attempts: 1}
			diff := run(true, "diff")
			if !strings.Contains(diff, "kp_job_queue") || strings.Contains(diff, "kp_deadline_receipts") {
				t.Fatal("count-only schedules must declare only a queue")
			}
			project.Modules[0].Schedule.Notification = &schema.DeadlineNotification{Team: "intake", Template: "overdue"}
			diff = run(true, "diff")
			if !strings.Contains(diff, "kp_deadline_receipts") {
				t.Fatal("signed notice schedules must declare their ledger")
			}
			ok := mode == "new" || mode == "prior" || mode == "legacy" || mode == "legacy queue"
			run(ok, "check")
			run(true, "create", "notices")
			run(ok, "check")
			run(ok, "apply")
			if !ok {
				var count int
				if err := db.QueryRow("SELECT count(*) FROM kp_migrations").Scan(&count); err != nil || count != 1 {
					t.Fatal("failed adoption changed the baseline")
				}
				return
			}
			run(true, "verify")
			if mode == "new" {
				exec("INSERT INTO kp_job_queue VALUES ('workflow-checks',3,?)", string(payload))
				exec("INSERT INTO kp_deadline_receipts VALUES (?, 'confirmed',2,'Notice-1')", strings.Repeat("1", 64))
			}
			run(false, "rollback-check")
			run(false, "rollback")
			project.Modules[0].Schedule = nil
			if diff := run(true, "diff"); diff != "" {
				t.Fatal("retiring a schedule proposed destructive DDL")
			}
			run(true, "verify")
			var body string
			if err := db.QueryRow("SELECT body FROM kp_job_queue WHERE tenant='workflow-checks' AND revision=3").Scan(&body); err != nil || body != string(payload) {
				t.Fatal("inactive history changed")
			}
			if mode != "legacy queue" {
				var n int
				if err := db.QueryRow("SELECT count(*) FROM kp_deadline_receipts WHERE state='confirmed' AND attempts=2").Scan(&n); err != nil || n != 1 {
					t.Fatal("notice history changed")
				}
			}
			after, err := os.ReadFile(filepath.Join(project.Root, "migrations", "000001-baseline.json"))
			if err != nil || !bytes.Equal(original, after) {
				t.Fatal("migration history changed")
			}
			exec("ALTER TABLE kp_deadline_receipts ADD COLUMN private_data TEXT")
			run(false, "verify")
			run(false, "check")
		})
	}
}
