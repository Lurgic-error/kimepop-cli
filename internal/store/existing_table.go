package store

import (
	"context"
	"database/sql"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"maps"
	"slices"
	"strings"
)

// Source identifiers are checked again at the SQL boundary. All request
// parameters still use the normal store bindings, cursor and policy checks.
func existingSource(m schema.Module) (string, error) {
	if err := m.ValidateStorage(); err != nil {
		return "", err
	}
	t := m.ExistingTable
	quote := func(s string) string { return `"` + s + `"` }
	id := quote(t.ID) + "::text"
	version := quote(t.Version)
	fields := []string{literal(m.ID), id, "'isArchived'", "false", "'version'", version}
	if m.InitialStatus != "" {
		fields = append(fields, "'status'", literal(m.InitialStatus))
	}
	for _, f := range slices.Sorted(maps.Keys(t.Columns)) {
		fields = append(fields, literal(f), quote(t.Columns[f]))
	}
	return "(SELECT " + literal(m.Key) + "::text AS module," + id + " AS id," + version + " AS version,jsonb_strip_nulls(jsonb_build_object(" + strings.Join(fields, ",") + ")) AS data FROM ONLY " + quote(t.Schema) + "." + quote(t.Table) + ") AS mapped", nil
}

func verifyExistingTable(ctx context.Context, tx *sql.Tx, m schema.Module) error {
	if err := m.ValidateStorage(); err != nil {
		return err
	}
	t := m.ExistingTable
	// Reject views, inherited tables, non-unique keys and writable grants.
	rows, err := tx.QueryContext(ctx, `SELECT a.attname,typ.typname,a.attnotnull,
 EXISTS(SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid=c.oid AND i.indisprimary AND i.indisvalid AND i.indnkeyatts=1 AND i.indkey[0]=a.attnum)
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
 JOIN pg_catalog.pg_type typ ON typ.oid=a.atttypid
 WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
 AND typ.typnamespace='pg_catalog'::regnamespace
 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits h WHERE h.inhrelid=c.oid OR h.inhparent=c.oid)
 AND has_schema_privilege(n.oid,'USAGE') AND has_column_privilege(c.oid,a.attnum,'SELECT')
 AND NOT has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
 AND NOT has_any_column_privilege(c.oid,'INSERT,UPDATE')`, t.Schema, t.Table)
	if err != nil {
		return err
	}
	defer rows.Close()
	type column struct {
		kind         string
		required, pk bool
	}
	cols := map[string]column{}
	for rows.Next() {
		var name string
		var c column
		if err := rows.Scan(&name, &c.kind, &c.required, &c.pk); err != nil {
			return err
		}
		cols[name] = c
	}
	if err := rows.Err(); err != nil {
		return err
	}
	kinds := map[string][]string{"integer": {"int2", "int4"}, "string": {"text", "varchar"}, "text": {"text", "varchar"}, "boolean": {"bool"}, "uuid": {"uuid"}}
	id, v := cols[t.ID], cols[t.Version]
	if !id.pk || !id.required || !slices.Contains([]string{"uuid", "text", "varchar", "int2", "int4", "int8"}, id.kind) || !v.required || !slices.Contains(kinds["integer"], v.kind) {
		return fmt.Errorf("%s: check mapped primary key, version and read-only privileges", m.Key)
	}
	for k, f := range m.Fields {
		c := cols[t.Columns[k]]
		if f.Required != c.required || !slices.Contains(kinds[f.Type], c.kind) {
			return fmt.Errorf("%s: mapped type or nullability differs for %s", m.Key, k)
		}
	}
	return nil
}

func (db *DB) checkExisting(ctx context.Context, m schema.Module) error {
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	return verifyExistingTable(ctx, tx, m)
}
