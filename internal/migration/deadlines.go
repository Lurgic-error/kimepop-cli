package migration

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/dispatch"
	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Queue and receipt tables have a longer life than the schedule. Carry
// reviewed statements forward even after the last schedule is removed.
// These are operator assets, independent of the API's business layout.
func (p Project) withDeadlineTables(current *layout, previous layout) {
	if p.Enterprise || p.document() {
		return
	}
	queue := slices.Contains(previous.Statements, store.DeadlineQueueDDL)
	ledger := slices.Contains(previous.Statements, dispatch.DeadlineReceiptsDDL)
	for _, m := range p.Modules {
		if m.Schedule != nil {
			queue = true
			ledger = ledger || m.Schedule.Notification != nil
		}
	}
	if queue {
		current.Statements = append(current.Statements, store.DeadlineQueueDDL)
		if ledger {
			current.Statements = append(current.Statements, dispatch.DeadlineReceiptsDDL)
		}
		slices.Sort(current.Statements)
	}
}

type workerTable struct {
	name, ddl, columns string
}

var workerTables = [...]workerTable{
	{"kp_job_queue", store.DeadlineQueueDDL, "tenant:text,revision:int8,body:text"},
	{"kp_deadline_receipts", dispatch.DeadlineReceiptsDDL, "id:text,state:text,attempts:int4,receipt:text"},
}

var errWorkerStorage = errors.New("deadline storage differs from the generated schema or contains active work. Stop workers, cancel pending checks and review the prior installation")
var deadlineID = regexp.MustCompile("^deadline-[0-9a-f]{64}-v[1-9][0-9]{0,9}$")

func (w workerTable) installed(ctx context.Context, tx *sql.Tx, pg, lock bool) (bool, error) {
	var yes bool
	query := "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name=$1)"
	if pg {
		query = "SELECT to_regclass($1) IS NOT NULL"
	}
	if err := tx.QueryRowContext(ctx, query, w.name).Scan(&yes); err != nil || !yes {
		return false, err
	}
	if pg && lock {
		if _, err := tx.ExecContext(ctx, "LOCK TABLE "+w.name+" IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			return false, err
		}
	}
	// Exact compiler shape only. Reject additional indexes, rules or
	// triggers, even ones not prefixed with kp_ and outside the catalog.
	if !pg {
		var ddl string
		err := tx.QueryRowContext(ctx, "SELECT sql FROM sqlite_master WHERE type='table' AND name=$1 AND (SELECT count(*) FROM sqlite_master WHERE tbl_name=$1 AND sql IS NOT NULL)=1", w.name).Scan(&ddl)
		if err != nil || ddl != strings.Replace(w.ddl, "IF NOT EXISTS ", "", 1) {
			return false, errWorkerStorage
		}
		return true, nil
	}
	const exact = `SELECT c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity
 AND NOT c.relhastriggers AND NOT c.relhasrules AND NOT c.relispartition AND NOT c.relhassubclass
 AND (SELECT count(*) FROM pg_constraint WHERE conrelid=c.oid AND contype<>'n')=1
 AND (SELECT count(*) FROM pg_index WHERE indrelid=c.oid)=1
 AND EXISTS (SELECT 1 FROM pg_index i JOIN pg_class b ON b.oid=i.indexrelid
   WHERE i.indrelid=c.oid AND i.indisprimary AND i.indisvalid AND i.indisready AND i.indimmediate
   AND i.indnatts=1 AND i.indkey[0]=1 AND b.relname=c.relname||'_pkey')
 AND (SELECT string_agg(a.attname||':'||t.typname,',' ORDER BY a.attnum) FROM pg_attribute a
   JOIN pg_type t ON t.oid=a.atttypid WHERE a.attrelid=c.oid AND a.attnum>0)=$2
 AND NOT EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid
   WHERE a.attrelid=c.oid AND a.attnum>0 AND (a.attisdropped OR a.atthasdef OR NOT a.attnotnull
      OR a.attcollation<>t.typcollation OR a.attidentity<>'' OR a.attgenerated<>''))
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE c.oid=to_regclass($1) AND n.nspname=current_schema()`
	if err := tx.QueryRowContext(ctx, exact, w.name, w.columns).Scan(&yes); err != nil || !yes {
		return false, errWorkerStorage
	}
	return true, nil
}

func inactiveWorker(ctx context.Context, tx *sql.Tx) bool {
	rows, err := tx.QueryContext(ctx, "SELECT tenant, revision, CASE WHEN length(body)<=33554432 THEN body END FROM kp_job_queue LIMIT 2")
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var tenant, body string
		var revision int64
		var state jobs.Snapshot
		if rows.Scan(&tenant, &revision, &body) != nil || tenant != "workflow-checks" || revision <= 0 ||
			json.Unmarshal([]byte(body), &state) != nil || state == nil || len(state) > 4096 {
			return false
		}
		for id, job := range state {
			if id != job.ID || !deadlineID.MatchString(id) || job.Kind != "deadlines" || job.Token != "" ||
				(job.Status != "done" && job.Status != "cancelled" && job.Status != "failed") {
				return false
			}
		}
	}
	return rows.Err() == nil
}

// Older workers could install their own tables after the migration stamp
// was recorded. Permit only the exact addition now in review. Every other
// byte in the prior physical fingerprint must still match. Never use this
// path for startup, backups, backfills, verification or a mixed change.
func (p Project) acceptPriorWorker(ctx context.Context, tx *sql.Tx, command string, h []revision, n int, stamp string) bool {
	if p.Enterprise || p.document() || n < 1 || n > len(h) || len(h) > n+1 ||
		(command != "check" && !(command == "apply" && len(h) == n+1)) {
		return false
	}
	previous := h[n-1].Schema
	current, err := p.plan(ctx)
	if err != nil {
		return false
	}
	p.withDeadlineTables(&current, previous)
	if len(h) > n && !slices.Equal(h[n].Schema.Statements, current.Statements) {
		return false
	}
	diff, err := difference(previous, current)
	if err != nil || len(diff) == 0 {
		return false
	}
	pg := p.Driver == "postgres"
	var found [2]bool
	for _, line := range diff {
		i := slices.IndexFunc(workerTables[:], func(w workerTable) bool { return line == w.ddl+";" })
		if i < 0 {
			return false
		}
		found[i], err = workerTables[i].installed(ctx, tx, pg, command == "apply")
		if err != nil || (i == 0 && found[i] && !inactiveWorker(ctx, tx)) {
			return false
		}
	}
	for _, skip := range [][2]bool{{true, true}, {true, false}, {false, true}} {
		if skip[0] && !found[0] || skip[1] && !found[1] {
			continue
		}
		prior, err := store.CatalogBeforeDeadlineInstall(ctx, tx, pg, skip[0], skip[1])
		if err == nil && prior == stamp {
			return true
		}
	}
	return false
}

func (p Project) installDeadlineTables(ctx context.Context, tx *sql.Tx, h []revision, n int) error {
	if p.Enterprise || len(h) <= n {
		return nil
	}
	for i, w := range workerTables {
		if !slices.Contains(h[len(h)-1].Schema.Statements, w.ddl) || (n > 0 && slices.Contains(h[n-1].Schema.Statements, w.ddl)) {
			continue
		}
		exists, err := w.installed(ctx, tx, p.Driver == "postgres", true)
		if err != nil || (i == 0 && exists && !inactiveWorker(ctx, tx)) {
			return errWorkerStorage
		}
		if !exists {
			// Only the compiled constant may be executed, never file text.
			if _, err = tx.ExecContext(ctx, w.ddl); err != nil {
				return errWorkerStorage
			}
		}
	}
	return nil
}
