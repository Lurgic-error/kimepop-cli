package migration

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// Reuse the same scope, history and catalog checks used for record maintenance.
// A legacy, initialized store may be inspected before the first revision is written.
func (p Project) preflightScope(ctx context.Context, tx *sql.Tx, dsn, tenant, service string, out io.Writer) (bool, error) {
	stamp, err := p.inspectedScope(ctx, tx, tenant, service, app.Module{}, "", true)
	if err != nil {
		return false, err
	}
	name := filepath.Base(dsn)
	if p.Driver == "postgres" {
		if err = tx.QueryRowContext(ctx, "SELECT current_database()||'/'||current_schema()").Scan(&name); err != nil {
			return false, errors.New("cannot read database scope")
		}
	}
	fmt.Fprintln(out, "database", name)
	return stamp != "", nil
}

// Validate the intended contract against the existing values before creating
// a revision. Relational data may still live in kp_records before conversion.
func (p Project) inspectRecords(ctx context.Context, tx *sql.Tx, added map[string]bool, out io.Writer, history []string, preview bool) error {
	review, err := newSchemaReview(history)
	if err != nil {
		return err
	}
	total := 0
	for _, m := range p.Modules {
		source, err := store.RecordSource(m.Module)
		if err != nil {
			return err
		}
		if source != "kp_records" {
			q := "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='view' AND name=$1)"
			if p.Driver == "postgres" {
				q = "SELECT EXISTS(SELECT 1 FROM pg_views WHERE schemaname=current_schema() AND viewname=$1)"
			}
			var exists bool
			if err := tx.QueryRowContext(ctx, q, source).Scan(&exists); err != nil {
				return errors.New("cannot verify record source")
			}
			if !exists {
				source = "kp_records"
			}
		}
		if added == nil {
			if err := checkUnique(ctx, tx, m, source, p.Driver == "postgres"); err != nil {
				return err
			}
		}
		count, err := scanRecords(ctx, tx, m, source, added, review)
		if err != nil {
			return err
		}
		total += count
	}
	if err := review.finish(out, preview); err != nil {
		return err
	}
	fmt.Fprintln(out, "checked", total, "records")
	return nil
}

func scanRecords(ctx context.Context, tx *sql.Tx, m app.Module, source string, added map[string]bool, review *schemaReview) (int, error) {
	query := "SELECT id,version,data FROM " + source + " WHERE module=$1"
	if review != nil {
		query += " ORDER BY id"
	}
	rows, err := tx.QueryContext(ctx, query, m.Key)
	if err != nil {
		return 0, errors.New("cannot read persisted records")
	}
	defer rows.Close()
	n := 0
	for rows.Next() {
		var raw []byte
		var row map[string]any
		var id string
		var version int64
		if rows.Scan(&id, &version, &raw) != nil || json.Unmarshal(raw, &row) != nil || row == nil {
			return 0, fmt.Errorf("invalid record in %s", m.Key)
		}
		if review != nil {
			if err := review.observe(m.Key, []any{id, version, json.RawMessage(raw)}); err != nil {
				return 0, err
			}
		}
		if unsafeUndo(m.Key, row, added) {
			return 0, errors.New("new fields contain data, restore a reviewed snapshot instead")
		}
		if err = checkRecord(m, row); err != nil {
			return 0, err
		}
		n++
	}
	if rows.Err() != nil {
		return 0, errors.New("incomplete record validation")
	}
	return n, nil
}

// Only compiler-generated DROP INDEX statements are executed. Field names
// describe the effect of restoring the prior contract and stay out of SQL.
func printRollback(out io.Writer, history []revision, drops []string) {
	for _, stmt := range drops {
		fmt.Fprintln(out, stmt+";")
	}
	if steps, err := documentUndo(history); err == nil {
		for _, step := range steps {
			fmt.Fprintln(out, step)
		}
	}
}
