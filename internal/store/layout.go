package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

// Catalog fingerprints service-owned database objects without reading business data.
func Catalog(ctx context.Context, tx *sql.Tx, pg bool) (string, error) {
	return catalog(ctx, tx, pg, false, false)
}

// CatalogBeforeDeadlineInstall reconstructs the fingerprint that preceded
// an older operator's worker installation. Only migration review can use
// this projection after validating the two exact tables. Application
// startup, backups and ordinary migrations always use the full Catalog.
func CatalogBeforeDeadlineInstall(ctx context.Context, tx *sql.Tx, pg, queue, ledger bool) (string, error) {
	return catalog(ctx, tx, pg, queue, ledger)
}

func catalog(ctx context.Context, tx *sql.Tx, pg, queue, ledger bool) (string, error) {
	q := "SELECT type,name,sql FROM sqlite_master WHERE substr(name,1,3)='kp_' AND sql IS NOT NULL ORDER BY 1,2,3"
	if pg {
		q = `SELECT 'index',indexname,indexdef FROM pg_indexes WHERE schemaname=current_schema() AND left(indexname,3)='kp_'
 UNION ALL SELECT 'summary',matviewname,definition FROM pg_matviews WHERE schemaname=current_schema() AND left(matviewname,11)='kp_summary_'
 UNION ALL SELECT 'view',viewname,definition FROM pg_views WHERE schemaname=current_schema() AND left(viewname,3)='kp_'
 UNION ALL SELECT 'column',table_name,column_name||':'||udt_name||':'||is_nullable||':'||coalesce(column_default,'') FROM information_schema.columns WHERE table_schema=current_schema() AND left(table_name,3)='kp_' ORDER BY 1,2,3`
	}
	rows, err := tx.QueryContext(ctx, q)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var b strings.Builder
	for rows.Next() {
		var kind, name, def string
		if err = rows.Scan(&kind, &name, &def); err != nil {
			return "", err
		}
		if kind == "table" || kind == "column" {
			if (queue && name == "kp_job_queue") || (ledger && name == "kp_deadline_receipts") {
				continue
			}
		}
		if pg && kind == "index" && ((queue && name == "kp_job_queue_pkey") ||
			(ledger && name == "kp_deadline_receipts_pkey")) {
			continue
		}
		fmt.Fprintf(&b, "%q %q %q\n", kind, name, def)
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(b.String()))), rows.Err()
}

func FieldSignatures(modules []app.Module) (map[string]string, error) {
	fields := map[string]string{}
	for _, m := range modules {
		if m.ExistingTable != nil {
			raw, err := json.Marshal(m.ExistingTable)
			if err != nil {
				return nil, err
			}
			// This name cannot collide with a declared module field.
			fields[m.Key+".@source"] = fmt.Sprintf("postgres %x", sha256.Sum256(raw))
		}
		for name, f := range m.Fields {
			if f.InputOnly {
				continue
			}
			// Descriptive text, examples and optional indexes do not change a stored value.
			f.Description = ""
			f.Example = nil
			f.Index = false
			f.Unique = false
			f.Searchable = false
			raw, err := json.Marshal(f)
			if err != nil {
				return nil, err
			}
			fields[m.Key+"."+name] = f.Type + " " + fmt.Sprintf("%x", sha256.Sum256(raw))
		}
	}

	return fields, nil
}

func SchemaSignature(ctx context.Context, modules []app.Module, postgres, enterprise bool) (string, error) {
	fields, err := FieldSignatures(modules)
	if err != nil {
		return "", err
	}
	statements, err := SchemaSQL(ctx, modules, postgres, enterprise)
	if err != nil {
		return "", err
	}
	slices.Sort(statements)
	raw, err := json.Marshal([]any{fields, slices.Compact(statements)})
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(raw)), nil
}

// Legacy databases keep bootstrap behavior until an explicit baseline is
// committed. Managed services must never silently recreate rolled-back DDL.
func (db *DB) managed(ctx context.Context, tx *sql.Tx, modules []app.Module) (bool, error) {
	q := "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='kp_migrations' AND type='table')"
	if db.postgres {
		q = "SELECT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname=current_schema() AND tablename='kp_migrations')"
	}
	var enabled bool
	if err := tx.QueryRowContext(ctx, q).Scan(&enabled); err != nil || !enabled {
		return false, err
	}
	var expected, fingerprint, tenant, service string
	if err := tx.QueryRowContext(ctx, "SELECT layout,fingerprint,tenant,service FROM kp_migrations ORDER BY version DESC LIMIT 1").Scan(&expected, &fingerprint, &tenant, &service); err != nil {
		return true, err
	}
	if (tenant != "") != (db.scope != nil) || db.scope != nil && (*db.scope != scope{tenant, service} || !db.outbox) {
		return true, errors.New("migration scope mismatch")
	}
	if db.scope != nil {
		var bound scope
		if err := tx.QueryRowContext(ctx, "SELECT tenant,service FROM kp_scope WHERE singleton=1").Scan(&bound.tenant, &bound.service); err != nil || bound != *db.scope {
			return true, errors.New("database scope mismatch")
		}
	}
	actual, err := SchemaSignature(ctx, modules, db.postgres, db.outbox)
	if err != nil || actual != expected {
		return true, errors.New("unapplied schema change, review migrations")
	}
	got, err := Catalog(ctx, tx, db.postgres)
	if err != nil || got != fingerprint {
		return true, errors.New("database schema drift")
	}
	return true, nil
}
