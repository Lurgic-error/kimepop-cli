package migration

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Only new, ordinary, compiler-named indexes can be removed automatically.
var ordinary = regexp.MustCompile("^CREATE INDEX IF NOT EXISTS (kp_[0-9a-f]{24}) ON kp_records ")

func rollbackPlan(history []revision) ([]string, error) {
	n := len(history)
	if n < 2 {
		return nil, errors.New("baseline cannot be rolled back")
	}
	before, after := history[n-2].Schema, history[n-1].Schema
	if len(after.Require) > 0 {
		return nil, errors.New("contract migration requires a reviewed restore plan")
	}
	var drops []string
	for _, stmt := range after.Statements {
		if _, ok := slices.BinarySearch(before.Statements, stmt); ok {
			continue
		}
		match := ordinary.FindStringSubmatch(stmt)
		if match == nil {
			return nil, errors.New("unsafe rollback requires a reviewed restore plan")
		}
		drops = append(drops, "DROP INDEX "+match[1])
	}
	if len(drops) == 0 && len(addedNames(history)) == 0 {
		return nil, errors.New("no reversible changes")
	}
	return drops, nil
}

const createHistory = `CREATE TABLE IF NOT EXISTS kp_migrations (version INTEGER PRIMARY KEY, project TEXT NOT NULL, tenant TEXT NOT NULL, service TEXT NOT NULL, checksum TEXT NOT NULL, fingerprint TEXT NOT NULL, layout TEXT NOT NULL, applied TEXT NOT NULL)`
const createJournal = `CREATE TABLE IF NOT EXISTS kp_migration_events (version INTEGER NOT NULL, checksum TEXT NOT NULL, operation TEXT NOT NULL, occurred TEXT NOT NULL)`

func (p Project) execute(ctx context.Context, h []revision, args []string, out io.Writer) error {
	command := args[0]
	dsn := os.Getenv("DATABASE_URL")
	if p.restorePath != "" {
		dsn = p.restorePath
	}
	if dsn == "" {
		return errors.New("set DATABASE_URL for migrations")
	}
	var tenant, service string
	if p.Enterprise {
		tenant, service = os.Getenv("TENANT_ID"), os.Getenv("JWT_AUDIENCE")
		if strings.TrimSpace(tenant) == "" || strings.TrimSpace(service) == "" {
			return errors.New("enterprise migrations require tenant and service scope")
		}
	}
	pg := p.Driver == "postgres"
	driver := p.Driver
	if pg {
		driver = "pgx"
	} else {
		if strings.ContainsAny(dsn, "?#") || strings.HasPrefix(dsn, "file:") || dsn == ":memory:" {
			return errors.New("use a persistent SQLite file path")
		}
		if command != "apply" || os.Getenv("KIMEPOP_REVIEWED_DATA") != "" {
			if _, err := os.Stat(dsn); err != nil {
				return errors.New("SQLite database not found")
			}
		}
		dsn += "?_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)"
	}
	db, err := sql.Open(driver, dsn)
	if err != nil {
		return errors.New("migration driver unavailable")
	}
	defer db.Close()
	var options *sql.TxOptions
	if p.receiptReview != "" {
		options = &sql.TxOptions{ReadOnly: command == "receipts", Isolation: sql.LevelSerializable}
	}
	if command == "check" || command == "rollback-check" || p.maintenance.preview() {
		options = &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelSerializable}
	}
	transfer := command == "tenant-export" || command == "tenant-import"
	if command == "tenant-provision" && p.tenantReview != nil {
		// Re-read eligibility under the existing PostgreSQL advisory lock.
		options = &sql.TxOptions{Isolation: sql.LevelReadCommitted, ReadOnly: p.tenantReview.preview()}
	}
	if transfer {
		if !p.Enterprise {
			return errors.New("tenant transfers require an enterprise project")
		}
		options = &sql.TxOptions{Isolation: sql.LevelSerializable, ReadOnly: p.tenantReview != nil && p.tenantReview.preview()}
	}
	tx, err := db.BeginTx(ctx, options)
	if err != nil {
		return errors.New("cannot open migration database")
	}
	defer tx.Rollback()
	if command == "check" || command == "rollback-check" {
		managed, err := p.preflightScope(ctx, tx, dsn, tenant, service, out)
		if err != nil {
			return err
		}
		if !managed {
			if command == "rollback-check" {
				return errors.New("no migration history")
			}
			for _, v := range h {
				fmt.Fprintln(out, "pending", v.filename(), v.hash)
			}
			return p.inspectRecords(ctx, tx, nil, out, nil, true)
		}
	}
	provision := command == "tenant-provision"
	var access tenantGrant
	if provision {
		if !pg || !p.Enterprise {
			return errProvision
		}
		access, err = p.newTenant(ctx, tx, tenant, service, h[len(h)-1])
		if err != nil || (p.tenantReview != nil && p.tenantReview.preview()) {
			return err
		}
		command = "apply"
	}
	if p.maintenance.preview() {
		// Do not initialize journals, touch history or lock writers on a preview.
	} else if p.receiptReview != "" && command == "prune-receipts" {
		if pg {
			if _, err = tx.ExecContext(ctx, "LOCK TABLE kp_receipts IN SHARE ROW EXCLUSIVE MODE"); err != nil {
				return errors.New("cannot lock receipt history")
			}
		}
	} else if command == "prune-receipts" || command == "apply" || command == "rollback" || command == "backfill" || command == "repair" || command == "maintain" {
		if pg {
			if _, err = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(495852341)"); err != nil {
				return errors.New("migration lock failed")
			}
			if p.maintenance != nil && (command == "repair" || command == "backfill") {
				if _, err = tx.ExecContext(ctx, "LOCK TABLE kp_records IN SHARE ROW EXCLUSIVE MODE"); err != nil {
					return errors.New("cannot lock records for maintenance")
				}
			}
		}
		for _, stmt := range []string{createHistory, createJournal, "UPDATE kp_migrations SET version=version WHERE 1=0"} {
			if _, err = tx.ExecContext(ctx, stmt); err != nil {
				return errors.New("cannot initialize migration history")
			}
		}
	}
	rows, err := tx.QueryContext(ctx, "SELECT version,project,tenant,service,checksum,fingerprint,applied FROM kp_migrations ORDER BY version")
	if err != nil {
		return errors.New("no migration history, apply the baseline first")
	}
	var stamps, history []string
	for rows.Next() {
		var v int
		var name, owner, audience, hash, stamp, at string
		if err = rows.Scan(&v, &name, &owner, &audience, &hash, &stamp, &at); err != nil {
			return err
		}
		if v != len(stamps)+1 || v > len(h) || name != p.Name || tenant != owner || service != audience || h[v-1].hash != hash {
			return errors.New("migration checksum, scope or version mismatch")
		}
		stamps = append(stamps, stamp)
		history = append(history, hash+" "+at)
		fmt.Fprintln(out, "applied", h[v-1].filename(), hash, at)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	rows.Close()
	applied := len(stamps)
	for _, pending := range h[applied:] {
		fmt.Fprintln(out, "pending", pending.filename(), pending.hash)
	}
	if applied > 0 {
		got, err := store.Catalog(ctx, tx, pg)
		if err != nil || got != stamps[applied-1] &&
			!p.acceptPriorWorker(ctx, tx, command, h, applied, stamps[applied-1]) {
			return errors.New("database schema drift detected")
		}
	}
	if command == "check" {
		if applied > 0 && len(h)-applied > 1 {
			return errors.New("apply pending revisions in order with matching source")
		}
		return p.inspectRecords(ctx, tx, nil, out, history, true)
	}
	last := h[len(h)-1]
	if p.maintenance != nil {
		if err := p.prepareMaintenance(ctx, tx, h, history, tenant, service); err != nil {
			return err
		}
		// New tables may be absent. Report only eligible backfills.
		if p.maintenance.Pending && command == "inspect" {
			return nil
		}
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	switch command {
	case "receipts", "prune-receipts", "inspect", "maintain", "repair":
		if command == "repair" && strings.Contains(args[1], ".") && applied == len(h) {
			return p.batch(ctx, tx, args[1], layout{}, nil, tenant, out, true)
		}
		if applied != len(h) {
			return errors.New("pending migrations")
		}
		if p.receiptReview != "" {
			return p.reviewSQLReceipts(ctx, tx, history, tenant, service, out)
		}
		return p.operations(ctx, tx, args, out)
	case "tenant-export", "tenant-import":
		if applied != len(h) {
			return errors.New("pending migrations")
		}
		if p.tenantReview != nil && command == "tenant-export" {
			if err := p.reviewExport(ctx, tx, history, tenant, service, last); err != nil || p.tenantReview.preview() {
				return err
			}
		}
		return p.transfer(ctx, tx, history, tenant, service, last, command == "tenant-import", out)
	case "backup":
		if applied == 0 {
			return errors.New("no managed database")
		}
		if err = tx.Rollback(); err != nil {
			return err
		}
		return p.backup(ctx, db, pg, dsn, out)
	case "backfill":
		if applied < 1 || applied+1 != len(h) {
			return errors.New("backfill requires one pending revision")
		}
		return p.batch(ctx, tx, args[1], h[applied-1].Schema, last.Schema.Require, tenant, out, false)
	case "status":
		return nil
	case "verify":
		if applied != len(h) {
			return errors.New("pending migrations")
		}
		if err = p.checkRecords(ctx, tx); err != nil {
			return err
		}
		fmt.Fprintln(out, "verified", last.hash)
		return nil
	case "apply":
		// Validate after taking the write lock and before any store conversion.
		if os.Getenv("KIMEPOP_REVIEWED_DATA") != "" {
			if pg {
				if _, err = tx.ExecContext(ctx, "LOCK TABLE kp_records IN SHARE MODE"); err != nil {
					return errors.New("cannot lock records")
				}
			}
			if err := p.inspectRecords(ctx, tx, nil, io.Discard, history, false); err != nil {
				return err
			}
		}
		if applied == len(h) {
			return nil
		}
		if len(h)-applied > 1 && applied != 0 {
			return errors.New("apply pending migrations in revision order using matching source trees")
		}
		var before map[string]bool
		if pg && p.Enterprise && !provision && applied > 0 {
			access, before, err = existingTenant(ctx, tx)
			if err != nil {
				return err
			}
		}
		if err = store.InitializeIn(ctx, tx, p.Modules, pg, tenant, service); err != nil {
			return errors.New("migration failed, check scope and existing data constraints")
		}
		if err = p.installDeadlineTables(ctx, tx, h, applied); err != nil {
			return err
		}
		if pg {
			if _, err = tx.ExecContext(ctx, "LOCK TABLE kp_records IN SHARE MODE"); err != nil {
				return errors.New("cannot lock records")
			}
		}
		if err = p.checkRecords(ctx, tx); err != nil {
			return err
		}
		fingerprint, err := store.Catalog(ctx, tx, pg)
		if err != nil {
			return errors.New("cannot verify migrated schema")
		}
		signature, err := store.SchemaSignature(ctx, p.Modules, pg, p.Enterprise)
		if err != nil {
			return err
		}
		for _, v := range h[applied:] {
			if _, err = tx.ExecContext(ctx, "INSERT INTO kp_migrations(version,project,tenant,service,checksum,fingerprint,layout,applied) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", v.Version, p.Name, tenant, service, v.hash, fingerprint, signature, now); err != nil {
				return errors.New("migration registration failed")
			}
			if err = record(ctx, tx, v, command, now); err != nil {
				return err
			}
		}
		if access.role != "" {
			if err := access.apply(ctx, tx, before); err != nil {
				return err
			}
		}
		if provision {
			command = "tenant-provision"
			if p.tenantReview != nil && !p.tenantReview.provisioned(ctx, tx) {
				return errProvision
			}
			if record(ctx, tx, last, command, now) != nil {
				return errProvision
			}
		}
	case "rollback", "rollback-check":
		if applied != len(h) {
			return errors.New("pending migrations")
		}
		drops, err := rollbackPlan(h)
		if err != nil {
			return err
		}
		if pg && command == "rollback" {
			if _, err = tx.ExecContext(ctx, "LOCK TABLE kp_records IN SHARE MODE"); err != nil {
				return errors.New("cannot lock records")
			}
		}
		if err = p.inspectRecords(ctx, tx, addedNames(h), out, history, command == "rollback-check"); err != nil || command == "rollback-check" {
			return err
		}
		for _, stmt := range drops {
			if _, err = tx.ExecContext(ctx, stmt); err != nil {
				return errors.New("rollback failed")
			}
		}
		got, err := store.Catalog(ctx, tx, pg)
		if err != nil || got != stamps[applied-2] {
			return errors.New("rollback would not restore the previous catalog")
		}
		if _, err = tx.ExecContext(ctx, "DELETE FROM kp_migrations WHERE version=$1", last.Version); err != nil {
			return err
		}
		if err = record(ctx, tx, last, command, now); err != nil {
			return err
		}
	default:
		return errors.New("unsupported migration operation")
	}
	if err = tx.Commit(); err != nil {
		return errors.New("commit failed, verify database state")
	}
	fmt.Fprintln(out, command, "committed", last.filename())
	return nil
}
func record(ctx context.Context, tx *sql.Tx, v revision, operation, now string) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO kp_migration_events(version,checksum,operation,occurred) VALUES($1,$2,$3,$4)", v.Version, v.hash, operation, now)
	return err
}

// Stream records without exposing values in diagnostics. A reviewed backfill
// may populate a field before the service starts requiring it.
func (p Project) checkRecords(ctx context.Context, tx *sql.Tx) error {
	for _, m := range p.Modules {
		if m.Files {
			if err := verifyAttachments(ctx, tx); err != nil {
				return err
			}
			break
		}
	}
	for _, m := range p.Modules {
		if err := p.checkLinks(ctx, tx, m); err != nil {
			return err
		}
		if err := store.VerifyProjection(ctx, tx, m.Module); err != nil {
			return err
		}
		source, err := store.RecordSource(m.Module)
		if err != nil {
			return err
		}
		if _, err = scanRecords(ctx, tx, m, source, nil, nil); err != nil {
			return err
		}
	}
	return nil
}

func checkRecord(m app.Module, row map[string]any) error {
	if order, err := formulaOrder(m); err == nil {
		m.Calculations = order
		if _, changes, e := recalculate(m, row); e != nil || len(changes) > 0 {
			return fmt.Errorf("run migrate-fields %s --recalculate before migration", m.Key)
		}
	}
	for key, f := range m.Fields {
		if f.InputOnly || f.Computed != nil && f.Computed.Virtual {
			continue
		}
		f.Required = f.RequiredFor(row) || f.Numbering != nil || f.Computed != nil
		if tracksNumbers(f.Numbering) {
			meta, _ := row["metadata"].(map[string]any)
			states, _ := meta["numberStates"].(map[string]any)
			if state := states[key]; state != "issued" && state != "reserved" && state != "void" {
				return fmt.Errorf("run backfill-numbers %s.%s before migration", m.Key, key)
			}
		}
		invalid := f.Validate(row[key]) != nil
		if f.Type == "secret" && row[key] != nil {
			v, _ := row[key].(string)
			invalid = !strings.HasPrefix(v, "scrypt$")
		}
		if f.Type == "encrypted" && row[key] != nil {
			v, _ := row[key].(string)
			invalid = !strings.HasPrefix(v, "kp-v1.") && !strings.HasPrefix(v, "kp-v2.")
		}
		if invalid || f.Validator != "" && row[key] != nil && !m.Validators[f.Validator].Accepts(row, row[key]) {
			return fmt.Errorf("backfill required for %s.%s", m.Key, key)
		}
	}
	return nil
}
