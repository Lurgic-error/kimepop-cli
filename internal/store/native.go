package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"maps"
	"slices"
	"strings"
)

func literal(value string) string    { return "'" + strings.ReplaceAll(value, "'", "''") + "'" }
func nativeSuffix(key string) string { return strings.ToLower(strings.ReplaceAll(key, "/", "_")) }

// RecordSource returns the read model for the validated module. No identifiers
// from a request participate in SQL generation.
func RecordSource(m schema.Module) (string, error) {
	if m.ExistingTable != nil {
		return existingSource(m)
	}
	if m.Storage != "relational" {
		return "kp_records", nil
	}
	if err := m.ValidateStorage(); err != nil {
		return "", err
	}
	return "kp_read_" + nativeSuffix(m.Key), nil
}

type nativeColumn struct {
	name, alias, kind, target string
}

type nativePlan struct {
	fields                          []string
	columns                         map[string]nativeColumn
	table, source, save, selectRows string
}

func nativeLayout(m schema.Module, pg bool) (projection, []string, error) {
	p := &nativePlan{fields: m.NativeFields(), source: "kp_read_" + nativeSuffix(m.Key)}
	name := "kp_native_" + nativeSuffix(m.Key)
	p.table, p.columns = name, make(map[string]nativeColumn)
	var nativeColumns []string
	cols := []string{"module", "id"}
	values := []string{"$1", "$2"}
	from := []string{"module", "id"}
	defs := []string{"module TEXT NOT NULL CHECK(module=" + literal(m.Key) + ")", "id TEXT NOT NULL", "kp_created TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP"}
	constraints := []string{"PRIMARY KEY(module,id)", "FOREIGN KEY(module,id) REFERENCES kp_records(module,id) ON DELETE CASCADE"}
	if pg {
		defs[2] = "kp_created TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP"
	}
	var assignments, selects, keys, extras []string
	for i, k := range p.fields {
		f := m.Fields[k]
		col := `"` + k + `"`
		kind := columnType(f, pg)
		column := nativeColumn{name: col, alias: fmt.Sprintf("kp_c%d", i), kind: kind}
		if f.Checked() {
			column.target = f.To
		}
		p.columns[k] = column
		nativeColumns = append(nativeColumns, "n."+col+" AS "+column.alias)
		def := col + " " + kind
		if f.Required {
			def += " NOT NULL"
		}
		if f.Type == "enum" {
			enum := make([]string, len(f.Values))
			for i, val := range f.Values {
				enum[i] = literal(val)
			}
			def += " CHECK(" + col + " IN (" + strings.Join(enum, ",") + "))"
		}
		if f.Unique {
			def += " UNIQUE"
		}
		if f.Checked() && f.OnDelete != "allow" {
			marker := fmt.Sprintf("kp_target_%d", i)
			defs = append(defs, marker+" TEXT GENERATED ALWAYS AS ("+literal(f.To)+") STORED")
			constraints = append(constraints, "FOREIGN KEY("+marker+","+col+") REFERENCES kp_records(module,id)")
		}
		defs = append(defs, def)
		cols = append(cols, col)
		values = append(values, fmt.Sprintf("$%d", i+3))
		from = append(from, "CAST(data ->> "+literal(k)+" AS "+kind+")")
		assignments = append(assignments, col+"=excluded."+col)
		expression := "n." + col
		if pg {
			switch f.Type {
			case "decimal", "percentage":
				expression = "CAST(" + expression + " AS TEXT)"
			case "timestamp":
				expression = "to_char(" + expression + " AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')"
			}
		} else if f.Type == "boolean" {
			expression = "json(CASE " + expression + " WHEN 0 THEN 'false' WHEN 1 THEN 'true' END)"
		}
		selects = append(selects, literal(k), expression)
		keys = append(keys, literal("$."+k))
		if !f.Unique && (f.Index || f.Type == "ref" || f.Searchable || slices.Contains(m.Display, k)) {
			extras = append(extras, fmt.Sprintf("CREATE INDEX IF NOT EXISTS kp_%x ON %s (%s)", indexKey(m.Key, "native:"+k, false), name, col))
		}
	}
	for _, idx := range m.Indexes {
		var columns []string
		for _, k := range idx.Columns() {
			dir := " ASC"
			if idx.Fields[k] < 0 {
				dir = " DESC"
			}
			columns = append(columns, `"`+k+`"`+dir)
		}
		list := strings.Join(columns, ",")
		unique := ""
		if idx.Options.Unique {
			unique = "UNIQUE "
		}
		extras = append(extras, fmt.Sprintf("CREATE %sINDEX IF NOT EXISTS kp_%x ON %s (%s)", unique, indexKey(m.Key, "native:"+list, idx.Options.Unique), name, list))
	}
	insert := "INSERT INTO " + name + "(" + strings.Join(cols, ",") + ") "
	p.save = insert + "VALUES(" + strings.Join(values, ",") + ") ON CONFLICT(module,id) DO UPDATE SET " + strings.Join(assignments, ",")
	jsonExpr := "json_patch(r.data,json_object(" + strings.Join(selects, ",") + "))"
	strip := "json_remove(data," + strings.Join(keys, ",") + ")"
	createView := "CREATE VIEW IF NOT EXISTS "
	if pg {
		jsonExpr = "r.data || jsonb_strip_nulls(jsonb_build_object(" + strings.Join(selects, ",") + "))"
		fields := make([]string, len(p.fields))
		for i, k := range p.fields {
			fields[i] = literal(k)
		}
		strip = "data - ARRAY[" + strings.Join(fields, ",") + "]::text[]"
		createView = "CREATE OR REPLACE VIEW "
	}
	// Reuse the view's projection while exposing typed columns to the planner.
	// Generated aliases cannot collide with public field names such as data.
	p.selectRows = "SELECT n.module,n.id," + jsonExpr + " AS data," + strings.Join(nativeColumns, ",") +
		" FROM kp_records r JOIN " + name + " n ON r.module=n.module AND r.id=n.id"
	where := " WHERE module=" + literal(m.Key)
	ddl := []string{
		"CREATE TABLE IF NOT EXISTS " + name + " (" + strings.Join(append(defs, constraints...), ",") + ")",
		insert + "SELECT " + strings.Join(from, ",") + " FROM kp_records r" + where + " AND NOT EXISTS(SELECT 1 FROM " + name + " n WHERE n.id=r.id) ON CONFLICT(module,id) DO NOTHING",
		"UPDATE kp_records SET data=" + strip + where + " AND data<>" + strip,
		createView + p.source + " AS SELECT r.module,r.id,r.version," + jsonExpr + " AS data FROM kp_records r JOIN " + name + " n ON r.module=n.module AND r.id=n.id",
	}
	if !pg && (m.MaterializedSummary || m.Partitions > 0) {
		return projection{}, nil, fmt.Errorf("PostgreSQL required")
	}
	if m.Partitions > 0 {
		prefix := []string{ddl[0] + " PARTITION BY HASH (id)"}
		for i := range m.Partitions {
			prefix = append(prefix, fmt.Sprintf("CREATE TABLE IF NOT EXISTS %s_p%d PARTITION OF %s FOR VALUES WITH (MODULUS %d, REMAINDER %d)", name, i, name, m.Partitions, i))
		}
		ddl = append(prefix, ddl[1:]...)
	}
	if m.MaterializedSummary {
		extras = append(extras, "CREATE MATERIALIZED VIEW IF NOT EXISTS kp_summary_"+nativeSuffix(m.Key)+" AS SELECT count(*) AS records, max(kp_created) AS latest_insert FROM "+name)
	}
	return projection{native: p}, append(ddl, extras...), nil
}

func (t transaction) writeRecord(module, id string, version int, row app.Record, copies bool) error {
	if t.projections[module].mapped != "" {
		return fmt.Errorf("read-only mapped table")
	}
	if t.preservation.Held(module, id) {
		return app.ErrPreserved
	}
	plan := t.projections[module].native
	data := row
	args := []any{module, id}
	if plan != nil {
		data = maps.Clone(row)
		for _, key := range plan.fields {
			args = append(args, row[key])
			delete(data, key)
		}
	}
	raw, err := t.protection.encode(module, id, data)
	if err != nil {
		return err
	}
	switch {
	case copies:
		err = changed(t.ExecContext(t.ctx, "UPDATE kp_records SET data=$1 WHERE module=$2 AND id=$3 AND version=$4", string(raw), module, id, version))
	case version == 1:
		_, err = t.ExecContext(t.ctx, "INSERT INTO kp_records(module,id,version,data) VALUES($1,$2,$3,$4)", module, id, version, string(raw))
	default:
		err = changed(t.ExecContext(t.ctx, "UPDATE kp_records SET data=$1,version=$2 WHERE module=$3 AND id=$4 AND version=$5", string(raw), version, module, id, version-1))
	}
	if plan == nil {
		return t.project(module, id, false, err)
	}
	if err != nil {
		return err
	}
	_, err = t.ExecContext(t.ctx, plan.save, args...)
	return err
}

func (t transaction) source(module string) string {
	if mapped := t.projections[module].mapped; mapped != "" {
		return mapped
	}
	if plan := t.projections[module].native; plan != nil {
		return plan.source
	}
	return "kp_records"
}
func verifyNative(ctx context.Context, tx *sql.Tx, m schema.Module) error {
	source, err := RecordSource(m)
	if err != nil {
		return err
	}
	var clauses []string
	for _, key := range m.NativeFields() {
		clauses = append(clauses, "(data -> "+literal(key)+") IS NOT NULL")
	}
	var mixed bool
	if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM kp_records WHERE module=$1 AND ("+strings.Join(clauses, " OR ")+"))", m.Key).Scan(&mixed); err != nil {
		return err
	}
	if mixed {
		return fmt.Errorf("ambiguous native fields in %s", m.Key)
	}
	var missing bool
	if err = tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT id FROM kp_records WHERE module=$1 EXCEPT SELECT id FROM "+source+")", m.Key).Scan(&missing); err != nil {
		return err
	}
	if missing {
		return fmt.Errorf("missing native rows in %s", m.Key)
	}
	return nil
}

// Check source documents before a cast can truncate, round or silently
// substitute a value. Never repopulate an existing authoritative table.
func (db *DB) prepareNative(ctx context.Context, tx *sql.Tx, m schema.Module) error {
	if err := m.ValidateStorage(); err != nil {
		return err
	}
	q := "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=$1)"
	if db.postgres {
		if _, err := tx.ExecContext(ctx, "LOCK TABLE kp_records IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			return err
		}
		q = "SELECT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname=current_schema() AND tablename=$1)"
	}
	var exists bool
	if err := tx.QueryRowContext(ctx, q, "kp_native_"+nativeSuffix(m.Key)).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return verifyNative(ctx, tx, m)
	}
	rows, err := tx.QueryContext(ctx, "SELECT data FROM kp_records WHERE module=$1", m.Key)
	if err != nil {
		return err
	}
	defer rows.Close()
	fields := m.NativeFields()
	for rows.Next() {
		var body []byte
		var row app.Record
		if err := rows.Scan(&body); err != nil {
			return err
		}
		if json.Unmarshal(body, &row) != nil || row == nil {
			return fmt.Errorf("invalid source for %s", m.Key)
		}
		for _, key := range fields {
			if m.Fields[key].Validate(row[key]) != nil {
				return fmt.Errorf("invalid native value for %s.%s", m.Key, key)
			}
		}
	}
	return rows.Err()
}

// Join only tables and columns from the validated, service-local layout.
// Both sides of a forward join are bounded by IDs from the same read transaction.
func (t transaction) visitSource(module string, q app.Query, bind func(string) string) (string, error) {
	plan := t.projections[module].native
	if q.From != nil {
		link := q.From
		owner := t.projections[link.Module].native
		if plan == nil || owner == nil || module == "" || owner.columns[link.Field].target != module ||
			len(link.IDs) == 0 || len(link.IDs) > 100 || len(q.IDs) == 0 || len(q.IDs) > 100 || q.ReferenceField != "" {
			return "", fmt.Errorf("invalid relational source")
		}
		var ids []string
		for _, id := range link.IDs {
			ids = append(ids, bind(id))
		}
		// Many source records may share a target. Read its data once.
		return "(" + plan.selectRows + " JOIN (SELECT DISTINCT " + owner.columns[link.Field].name +
			" AS kp_link FROM " + owner.table + " WHERE id IN (" + strings.Join(ids, ",") + ")) links ON links.kp_link=n.id) records", nil
	}
	if plan == nil {
		return t.source(module), nil
	}
	rows := plan.selectRows
	if col := plan.columns[q.ReferenceField]; col.target != "" && len(q.IDs) > 0 {
		if parent := t.projections[col.target].native; parent != nil {
			rows += " JOIN " + parent.table + " parent ON parent.id=n." + col.name
		}
	}
	return "(" + rows + ") records", nil
}

// CREATE TABLE IF NOT EXISTS cannot restore a dropped key. Compare paired
// columns and delete actions at startup without depending on generated names.
func (db *DB) verifyNativeKeys(ctx context.Context, tx *sql.Tx, modules []app.Module) error {
	stmt := `SELECT a."from", b."from", a.on_delete
 FROM pragma_foreign_key_list($1) a JOIN pragma_foreign_key_list($1) b ON a.id=b.id
 WHERE a.seq=0 AND b.seq=1 AND a."table"='kp_records' AND a."to"='module' AND b."to"='id'
 AND a.on_update='NO ACTION' AND (SELECT count(*) FROM pragma_foreign_key_list($1) c WHERE c.id=a.id)=2`
	if db.postgres {
		stmt = `SELECT a.attname,b.attname,CASE f.confdeltype WHEN 'c' THEN 'CASCADE' ELSE 'NO ACTION' END
 FROM pg_catalog.pg_constraint f
 JOIN pg_catalog.pg_attribute a ON a.attrelid=f.conrelid AND a.attnum=f.conkey[1]
 JOIN pg_catalog.pg_attribute b ON b.attrelid=f.conrelid AND b.attnum=f.conkey[2]
 JOIN pg_catalog.pg_attribute x ON x.attrelid=f.confrelid AND x.attnum=f.confkey[1]
 JOIN pg_catalog.pg_attribute y ON y.attrelid=f.confrelid AND y.attnum=f.confkey[2]
 WHERE f.contype='f' AND f.convalidated AND f.conrelid=to_regclass($1) AND f.confrelid='kp_records'::regclass
 AND cardinality(f.conkey)=2 AND x.attname='module' AND y.attname='id'
 AND f.confupdtype='a' AND f.confdeltype IN ('c','a')`
	}
	type pair struct{ marker, key, action string }
	for _, m := range modules {
		if m.Storage != "relational" {
			continue
		}
		expected := map[pair]bool{{"module", "id", "CASCADE"}: true}
		for i, k := range m.NativeFields() {
			if f := m.Fields[k]; f.Checked() && f.OnDelete != "allow" {
				expected[pair{fmt.Sprintf("kp_target_%d", i), k, "NO ACTION"}] = true
			}
		}
		rows, err := tx.QueryContext(ctx, stmt, "kp_native_"+nativeSuffix(m.Key))
		if err != nil {
			return err
		}
		for rows.Next() {
			var key pair
			if err := rows.Scan(&key.marker, &key.key, &key.action); err != nil {
				rows.Close()
				return err
			}
			delete(expected, key)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if len(expected) > 0 {
			return fmt.Errorf("missing native foreign key on %s", m.Key)
		}
	}
	return nil
}
