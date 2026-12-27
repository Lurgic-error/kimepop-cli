package store

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type projection struct {
	mapped         string
	count          bool
	upsert, remove string
	native         *nativePlan
}

func columnType(f schema.Field, postgres bool) string {
	switch f.Type {
	case "integer":
		return "BIGINT"
	case "boolean":
		return "BOOLEAN"
	}
	if postgres {
		switch f.Type {
		case "decimal", "percentage":
			return fmt.Sprintf("NUMERIC(%d,%d)", f.Precision, f.Scale)
		case "dateOnly":
			return "DATE"
		case "timestamp":
			return "TIMESTAMPTZ"
		case "uuid":
			return "UUID"
		}
	}
	return "TEXT"
}

// Persist a typed subset next to the canonical document. Column names and
// the module literal have passed the storage allowlist. Values come from
// the committed candidate in this transaction, never from interpolated SQL.
func projectionFor(m schema.Module, pg bool) (projection, []string, error) {
	if err := m.ValidateStorage(); err != nil {
		return projection{}, nil, err
	}
	if m.Storage == "relational" {
		return nativeLayout(m, pg)
	}
	if m.ExistingTable != nil {
		if !pg {
			return projection{}, nil, fmt.Errorf("existing tables require PostgreSQL")
		}
		source, err := existingSource(m)
		return projection{mapped: source}, nil, err
	}
	if m.Storage != "hybrid" {
		return projection{}, nil, nil
	}
	suffix := strings.ToLower(strings.ReplaceAll(m.Key, "/", "_"))
	table, view := "kp_entity_"+suffix, "kp_view_"+suffix
	cols := []string{"module", "id", "version"}
	parts := []string{"module TEXT NOT NULL CHECK(module='" + m.Key + "')", "id TEXT PRIMARY KEY", "version INTEGER NOT NULL CHECK(version>0)"}
	selectList := []string{"module", "id", "version"}
	updates := []string{"version=excluded.version"}
	for _, key := range m.Columns {
		f := m.Fields[key]
		col := `"` + key + `"`
		kind := columnType(f, pg)
		def := col + " " + kind
		if f.Required {
			def += " NOT NULL"
		}
		parts = append(parts, def)
		cols = append(cols, col)
		selectList = append(selectList, "CAST((data ->> '"+key+"') AS "+kind+") AS "+col)
		updates = append(updates, col+"=excluded."+col)
	}
	parts = append(parts, "FOREIGN KEY(module,id) REFERENCES kp_records(module,id) ON DELETE CASCADE")
	prefix := "CREATE VIEW IF NOT EXISTS "
	if pg {
		prefix = "CREATE OR REPLACE VIEW "
	}
	columns := strings.Join(cols, ",")
	insert := "INSERT INTO " + table + "(" + columns + ") SELECT " + columns + " FROM " + view
	ddl := []string{
		"CREATE TABLE IF NOT EXISTS " + table + " (" + strings.Join(parts, ",") + ")",
		prefix + view + " AS SELECT " + strings.Join(selectList, ",") + " FROM kp_records WHERE module='" + m.Key + "'",
		insert + " WHERE true ON CONFLICT(id) DO NOTHING",
	}
	return projection{upsert: insert + " WHERE id=$1 ON CONFLICT(id) DO UPDATE SET " + strings.Join(updates, ","), remove: "DELETE FROM " + table + " WHERE id=$1"}, ddl, nil
}
func (db *DB) createProjection(ctx context.Context, tx ddlExecutor, m schema.Module) error {
	_, ddl, err := projectionFor(m, db.postgres)
	if err != nil {
		return err
	}
	for _, query := range ddl {
		if _, err = tx.ExecContext(ctx, query); err != nil {
			return err
		}
	}
	return nil
}
func (t transaction) project(module, id string, remove bool, err error) error {
	if err != nil {
		return err
	}
	if p, ok := t.projections[module]; ok && p.native == nil && p.upsert != "" {
		q := p.upsert
		if remove {
			q = p.remove
		}
		_, err = t.ExecContext(t.ctx, q, id)
	}
	return err
}

// VerifyProjection compares both directions. Missing and extra rows are
// integrity errors even when the two tables have the same row count.
func VerifyProjection(ctx context.Context, tx *sql.Tx, m schema.Module) error {
	if m.Storage == "relational" {
		return verifyNative(ctx, tx, m)
	}
	if m.ExistingTable != nil {
		return verifyExistingTable(ctx, tx, m)
	}
	if m.Storage != "hybrid" {
		return nil
	}
	if err := m.ValidateStorage(); err != nil {
		return err
	}
	suffix := strings.ToLower(strings.ReplaceAll(m.Key, "/", "_"))
	table, view := "kp_entity_"+suffix, "kp_view_"+suffix
	for range 2 {
		var mismatch bool
		err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT * FROM "+table+" EXCEPT SELECT * FROM "+view+")").Scan(&mismatch)
		if err != nil || mismatch {
			return fmt.Errorf("%s: typed projection differs from records", m.Key)
		}
		table, view = view, table
	}
	return nil
}
