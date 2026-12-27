// Package store implements the repository contract for PostgreSQL and SQLite.
package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/telemetry"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	_ "github.com/jackc/pgx/v5/stdlib"
	"modernc.org/sqlite"

	core "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type DB struct {
	fieldKeys   FieldKeySource
	signals     querySignals
	replica     *sql.DB
	origin      origin
	projections map[string]projection
	pool        poolConfig
	protection  protection
	*sql.DB
	postgres bool
	outbox   bool
	scope    *scope
}

type Option func(*DB)

func WithOutbox(db *DB) { db.outbox = true }

func Open(ctx context.Context, driver, dsn string, modules []core.Module, options ...Option) (*DB, error) {
	if driver == "postgres" {
		driver = "pgx"
	}
	if driver != "pgx" && driver != "sqlite" {
		return nil, fmt.Errorf("unknown database %q", driver)
	}
	pool, err := poolSettings(driver == "sqlite")
	if err != nil {
		return nil, err
	}
	if driver == "sqlite" && (dsn == ":memory:" || strings.Contains(dsn, "mode=memory")) && (pool.lifetime != 0 || pool.idle == 0) {
		return nil, fmt.Errorf("cannot recycle in-memory SQLite connections")
	}
	if driver == "sqlite" && !strings.Contains(dsn, "busy_timeout") {
		// Apply on every new connection, including after a pool reconnect.
		delimiter := "?"
		if strings.Contains(dsn, "?") {
			delimiter = "&"
		}
		dsn += delimiter + fmt.Sprintf("_pragma=busy_timeout(%d)", pool.lock.Milliseconds())
	}
	if driver == "sqlite" && slices.ContainsFunc(modules, func(m core.Module) bool { return m.Storage == "relational" }) {
		sep := "?"
		if strings.Contains(dsn, "?") {
			sep = "&"
		}
		dsn += sep + "_pragma=foreign_keys(1)"
	}

	conn, err := sql.Open(driver, dsn)
	if err != nil {
		return nil, err
	}
	db := &DB{pool: pool, DB: conn, postgres: driver == "pgx"}
	if err := db.configureReads(); err != nil {
		conn.Close()
		return nil, err
	}
	for _, option := range options {
		option(db)
	}
	db.protection, err = encryption(ctx, modules, db.fieldKeys)
	if err != nil {
		conn.Close()
		return nil, err
	}
	pool.configure(conn)
	for _, m := range modules {
		plan, ddl, err := projectionFor(m.Module, db.postgres)
		if err != nil {
			conn.Close()
			return nil, err
		}
		plan.count = m.QueryPolicy != nil && m.QueryPolicy.Summary
		if plan.mapped != "" {
			if err := db.checkExisting(ctx, m.Module); err != nil {
				conn.Close()
				return nil, err
			}
		}
		if len(ddl) != 0 || plan.count || plan.mapped != "" {
			if db.projections == nil {
				db.projections = map[string]projection{}
			}
			db.projections[m.Key] = plan
		}
	}
	if err = db.migrate(ctx, modules); err != nil {
		conn.Close()
		return nil, err
	}
	if err := db.connectReplica(ctx); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func (db *DB) migrate(ctx context.Context, modules []core.Module) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if managed, err := db.managed(ctx, tx, modules); err != nil {
		return err
	} else if managed {
		return db.verifyNativeKeys(ctx, tx, modules)
	}
	for _, m := range modules {
		if m.Storage != "relational" {
			continue
		}
		var base bool
		q := "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='kp_records')"
		if db.postgres {
			q = "SELECT EXISTS(SELECT 1 FROM pg_tables WHERE schemaname=current_schema() AND tablename='kp_records')"
		}
		if err := tx.QueryRowContext(ctx, q).Scan(&base); err != nil {
			return err
		}
		if base {
			var populated bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM kp_records WHERE module=$1)", m.Key).Scan(&populated); err != nil {
				return err
			}
			if populated && verifyNative(ctx, tx, m.Module) != nil {
				return fmt.Errorf("use a reviewed migration to convert %s", m.Key)
			}
		}
	}
	if err := db.initialize(ctx, tx, modules); err != nil {
		return err
	}
	return tx.Commit()
}

type ddlExecutor interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

type statements []string

func (s *statements) ExecContext(_ context.Context, q string, _ ...any) (sql.Result, error) {
	*s = append(*s, q)
	return nil, nil
}

// SchemaSQL uses the service bootstrap path for offline previews. The
// caller provides compiler-validated identifiers and no connection.
func SchemaSQL(ctx context.Context, modules []core.Module, postgres, enterprise bool) ([]string, error) {
	var plan statements
	db := DB{postgres: postgres, outbox: enterprise}
	if err := db.initialize(ctx, &plan, modules); err != nil {
		return nil, err
	}
	return plan, nil
}

// InitializeIn runs bootstrap in the caller's migration transaction.
func InitializeIn(ctx context.Context, tx *sql.Tx, modules []core.Module, postgres bool, tenant, service string) error {
	db := DB{postgres: postgres, outbox: tenant != ""}
	if tenant != "" {
		WithScope(tenant, service)(&db)
	}
	return db.initialize(ctx, tx, modules)
}

func (db *DB) initialize(ctx context.Context, tx ddlExecutor, modules []core.Module) error {
	var err error
	dataType := "TEXT"
	if db.postgres {
		dataType = "JSONB"
	}
	for _, stmt := range []string{
		"CREATE TABLE IF NOT EXISTS kp_records (module TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, data " + dataType + " NOT NULL, PRIMARY KEY(module,id))",
		"CREATE TABLE IF NOT EXISTS kp_audit (module TEXT NOT NULL, id TEXT NOT NULL, event " + dataType + " NOT NULL)",
		"CREATE TABLE IF NOT EXISTS kp_login_budget(bucket TEXT PRIMARY KEY,expires BIGINT NOT NULL,used BIGINT NOT NULL)",
		"CREATE INDEX IF NOT EXISTS kp_login_expiry ON kp_login_budget(expires)",
		"CREATE INDEX IF NOT EXISTS kp_audit_record ON kp_audit (module,id)",
	} {
		if _, err = tx.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	if real, ok := tx.(*sql.Tx); ok {
		if err := db.bind(ctx, real); err != nil {
			return err
		}
	}
	if slices.ContainsFunc(modules, func(m core.Module) bool { return m.IdempotencySeconds > 0 || m.UsesCommandReceipts() }) {
		for _, q := range []string{"CREATE TABLE IF NOT EXISTS kp_receipts(token TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,expires BIGINT NOT NULL,record_id TEXT NOT NULL,tag TEXT NOT NULL)", "CREATE INDEX IF NOT EXISTS kp_receipt_expiry ON kp_receipts(expires)"} {
			if _, err = tx.ExecContext(ctx, q); err != nil {
				return err
			}
		}
	}
	if slices.ContainsFunc(modules, func(m core.Module) bool { return m.Files }) {
		if err := migrateFiles(ctx, tx, db.postgres); err != nil {
			return err
		}
	}
	if db.outbox {
		if err := migrateDelivery(ctx, tx, db.postgres); err != nil {
			return err
		}
	}
	for _, m := range modules {
		if m.ExistingTable != nil {
			if !db.postgres {
				return fmt.Errorf("existing tables require PostgreSQL")
			}
			if real, ok := tx.(*sql.Tx); ok {
				if err := verifyExistingTable(ctx, real, m.Module); err != nil {
					return err
				}
			}
			continue
		}
		if real, ok := tx.(*sql.Tx); ok && m.Storage == "relational" {
			if err := db.prepareNative(ctx, real, m.Module); err != nil {
				return err
			}
		}
		if err := db.createProjection(ctx, tx, m.Module); err != nil {
			return err
		}
		if m.QueryPolicy != nil && m.QueryPolicy.Summary {
			for _, q := range []string{"CREATE TABLE IF NOT EXISTS kp_counts(module TEXT PRIMARY KEY, records BIGINT NOT NULL CHECK(records>=0))", "INSERT INTO kp_counts(module,records) SELECT " + literal(m.Key) + ",count(*) FROM kp_records WHERE module=" + literal(m.Key) + " ON CONFLICT(module) DO NOTHING"} {
				if _, err = tx.ExecContext(ctx, q); err != nil {
					return err
				}
			}
		}
		if err := migrateNumbers(ctx, tx, m); err != nil {
			return err
		}

		indexes := map[string]bool{"isArchived": false, "createdAt": false}
		if len(m.Statuses) > 0 {
			indexes["status"] = false
		}
		if m.NeedsLookupIndex() {
			indexes[m.Display[0]] = false
		}
		for name, f := range m.Fields {
			if !f.InputOnly && (f.Index || f.Unique || f.Type == "ref" || f.Searchable || m.IAM && name == "refreshTokenHash") {
				indexes[name] = f.Unique
			}
		}
		// Keep the time column last for each of the common list filters.
		base := []string{"(data ->> 'isArchived')", "((data -> 'createdBy') ->> 'userId')"}
		if len(m.Statuses) > 0 {
			base = append(base, "(data ->> 'status')")
		}
		for _, first := range base {
			columns := first + " ASC,(data ->> 'createdAt') DESC"
			stmt := fmt.Sprintf("CREATE INDEX IF NOT EXISTS kp_%x ON kp_records (%s) WHERE module = '%s'", indexKey(m.Key, columns, false), columns, m.Key)
			if _, err = tx.ExecContext(ctx, stmt); err != nil {
				return err
			}
		}
		// The generator validates actor names using the same identifier rules as fields.
		for _, field := range m.ActorIndexes {
			for _, snapshot := range []string{"createdBy", "lastModifiedBy", "archivedBy"} {
				name := indexKey(m.Key, snapshot+"."+field, false)
				stmt := fmt.Sprintf("CREATE INDEX IF NOT EXISTS kp_%x ON kp_records (((data -> '%s') ->> '%s')) WHERE module = '%s'", name, snapshot, field, m.Key)
				if _, err = tx.ExecContext(ctx, stmt); err != nil {
					return err
				}
			}
		}
		for _, idx := range m.Indexes {
			var keys, predicates, present []string
			using := ""
			for _, k := range slices.Sorted(maps.Keys(idx.Options.Partial)) {
				switch val := idx.Options.Partial[k].(type) {
				case bool:
					if k != "isArchived" {
						return fmt.Errorf("invalid boolean index predicate")
					}
					literal := map[bool]string{true: "1", false: "0"}[val]
					if db.postgres {
						literal = map[bool]string{true: "'true'", false: "'false'"}[val]
					}
					predicates = append(predicates, "(data ->> 'isArchived') = "+literal)
				case string:
					predicates = append(predicates, "(data ->> '"+k+"') = '"+strings.ReplaceAll(val, "'", "''")+"'")
				case map[string]any:
					if db.postgres {
						predicates = append(predicates, "jsonb_typeof(data -> '"+k+"') = 'string'")
					} else {
						predicates = append(predicates, "json_type(data, '$."+k+"') = 'text'")
					}
				}
			}
			for _, k := range idx.Columns() {
				dir := " ASC"
				if idx.Fields[k] < 0 {
					dir = " DESC"
				}
				expression := "(data ->> '" + k + "')"
				present = append(present, expression+" IS NOT NULL")
				if idx.Options.Collation != nil {
					expression = "lower(" + expression + ")"
				}
				if idx.Fields[k] == schema.TextIndex && db.postgres {
					using = " USING gin"
					expression = "to_tsvector('simple'::regconfig," + expression + ")"
					dir = ""
				}
				keys = append(keys, expression+dir)
			}
			kind := ""
			if idx.Options.Unique {
				kind = "UNIQUE "
			}
			columns := strings.Join(keys, ",")
			if idx.Options.Sparse {
				predicates = append(predicates, "("+strings.Join(present, " OR ")+")")
			}
			where := ""
			if len(predicates) > 0 {
				where = " AND " + strings.Join(predicates, " AND ")
			}
			name := indexKey(m.Key, using+columns+where, idx.Options.Unique)
			stmt := fmt.Sprintf("CREATE %sINDEX IF NOT EXISTS kp_%x ON kp_records%s (%s) WHERE module = '%s'%s", kind, name, using, columns, m.Key, where)
			if _, err = tx.ExecContext(ctx, stmt); err != nil {
				return err
			}
		}
		for _, field := range slices.Sorted(maps.Keys(indexes)) {
			unique := indexes[field]
			// Module paths and field names are compiler-validated identifiers.
			kind := ""
			if unique {
				kind = "UNIQUE "
			}
			stmt := fmt.Sprintf("CREATE %sINDEX IF NOT EXISTS kp_%x ON kp_records ((data ->> '%s')) WHERE module = '%s'", kind, indexKey(m.Key, field, unique), field, m.Key)
			if _, err = tx.ExecContext(ctx, stmt); err != nil {
				return err
			}
		}
	}
	if real, ok := tx.(*sql.Tx); ok {
		return db.verifyNativeKeys(ctx, real, modules)
	}
	return nil
}

type transaction struct {
	preservation core.Preservation
	reads        *readTracker
	projections  map[string]projection
	protection   protection
	*sql.Tx
	ctx      context.Context
	postgres bool
}

func (db *DB) Transaction(ctx context.Context, fn func(core.Tx) error) (resultErr error) {
	ctx, finish := telemetry.Begin(ctx, "database", "transaction")
	defer func() { finish(resultErr) }()
	for attempt := 0; ; attempt++ {
		err := db.attempt(ctx, fn)
		var pg *pgconn.PgError
		if !db.postgres || !errors.As(err, &pg) || (pg.Code != "40001" && pg.Code != "40P01") {
			return err
		}
		// Only retry an explicit transaction abort. A connection loss while
		// committing can have an unknown outcome and must not repeat the work.
		if attempt >= 3 {
			return core.ErrConflict
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After((5 * time.Millisecond) << attempt):
		}
	}
}

func (db *DB) attempt(ctx context.Context, fn func(core.Tx) error) error {
	if !db.postgres && db.pool.statement > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, db.pool.statement)
		defer cancel()
	}
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if db.postgres {
		if err := db.pool.localTimeouts(ctx, tx); err != nil {
			return err
		}
	}
	unit, err := db.tenantUnit(ctx, tx)
	if err != nil {
		return err
	}
	if db.outbox {
		err = fn(deliveryTx{unit})
	} else {
		err = fn(unit)
	}
	if err == nil {
		err = tx.Commit()
	}
	var pg *pgconn.PgError
	var sq *sqlite.Error
	if errors.As(err, &pg) && pg.Code == "23505" ||
		errors.As(err, &sq) && (sq.Code() == 2067 || sq.Code() == 1555 || sq.Code() == 5) {
		return core.ErrConflict
	}
	return err
}

func (t transaction) Get(module, id string) (core.Record, error) {
	defer t.reads.observe(module, "get")()
	var raw []byte
	err := t.QueryRowContext(t.ctx, "SELECT data FROM "+t.source(module)+" WHERE module=$1 AND id=$2", module, id).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, core.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return t.protection.decode(module, id, raw)
}

func (t transaction) visitStatement(module string, q core.Query) (string, []any, error) {
	var args []any
	bind := func(v string) string { args = append(args, v); return fmt.Sprintf("$%d", len(args)) }
	source, err := t.visitSource(module, q, bind)
	if err != nil {
		return "", nil, err
	}
	var columns map[string]nativeColumn
	if plan := t.projections[module].native; plan != nil {
		columns = plan.columns
	}
	textColumn := func(k string) string {
		if col := columns[k]; col.kind == "TEXT" {
			return col.alias
		}
		return "CAST(data ->> " + bind(k) + " AS TEXT)"
	}
	stmt := "SELECT id,data FROM " + source + " WHERE module=" + bind(module)
	for key, value := range q.EncryptedEqual {
		token, err := t.protection.token(module, key, value)
		if err != nil {
			return "", nil, err
		}
		stmt += " AND CAST(data ->> " + bind("_kp_match_"+key) + " AS TEXT) = " + bind(token)
	}
	for k, v := range q.Equal {
		if !t.postgres && (k == "isArchived" || q.Boolean[k]) {
			if v == "false" {
				v = "0"
			} else {
				v = "1"
			}
		}
		stmt += " AND " + textColumn(k) + " = " + bind(v)
	}
	if q.AfterID != "" {
		stmt += " AND id>" + bind(q.AfterID)
	}
	if len(q.IDs) > 0 {
		key := "id"
		if q.ReferenceField != "" {
			key = textColumn(q.ReferenceField)
		}
		var placeholders []string
		for _, id := range q.IDs {
			placeholders = append(placeholders, bind(id))
		}
		stmt += " AND " + key + " IN (" + strings.Join(placeholders, ",") + ")"
	}
	if q.Prefix != "" {
		pattern := strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(q.Prefix) + "%"
		stmt += " AND LOWER(" + textColumn(q.PrefixField) + ") LIKE LOWER(" + bind(pattern) + ") ESCAPE '!'"
	}
	order := ""
	for _, term := range q.Sort {
		kind := "TEXT"
		if term.Numeric {
			kind = "DOUBLE PRECISION"
		}
		col := columns[term.Field]
		switch {
		case term.Decimal && !t.postgres:
			order += sqliteDecimalOrder(bind(term.Field), term.Descending)
			continue
		case term.Decimal && strings.HasPrefix(col.kind, "NUMERIC("), term.Numeric && col.kind == "BIGINT", !term.Numeric && !term.Decimal && col.kind == "TEXT":
			order += col.alias
		default:
			if term.Decimal {
				kind = "NUMERIC"
			}
			order += "CAST(data ->> " + bind(term.Field) + " AS " + kind + ")"
		}
		if term.Descending {
			order += " DESC"
		}
		order += " NULLS LAST, "
	}
	order += "id"

	return stmt + " ORDER BY " + order, args, nil
}

func (t transaction) Visit(module string, q core.Query, yield func(core.Record) bool) error {
	defer t.reads.observe(module, "visit")()
	stmt, args, err := t.visitStatement(module, q)
	if err != nil {
		return err
	}
	rows, err := t.QueryContext(t.ctx, stmt, args...)
	if err != nil {
		return err
	}
	defer rows.Close()

	for rows.Next() {
		var raw []byte
		var id string
		if err = rows.Scan(&id, &raw); err != nil {
			return err
		}
		r, err := t.protection.decode(module, id, raw)
		if err != nil {
			return err
		}
		for key, value := range q.EncryptedEqual {
			if r[key] != value {
				return errEnvelope
			}
		}
		if !yield(r) {
			break
		}
	}
	return rows.Err()
}

func (t transaction) Save(module, id string, version int, data core.Record) error {
	if t.reads.limit > 0 && version == 1 && !strings.HasPrefix(module, "_kp_") {
		n, err := recordUsage(t.ctx, t.Tx)
		if err != nil {
			return err
		}
		if n >= t.reads.limit {
			return core.Problem{Code: "RATE_LIMITED", Message: "Tenant record quota exhausted"}
		}
	}
	err := t.writeRecord(module, id, version, data, false)
	if err == nil && version == 1 && t.projections[module].count {
		return changed(t.ExecContext(t.ctx, "UPDATE kp_counts SET records=records+1 WHERE module=$1", module))
	}
	return err
}
func (t transaction) SaveCopies(module, id string, version int, data core.Record) error {
	return t.writeRecord(module, id, version, data, true)
}

func (t transaction) Delete(module, id string, version int) error {
	if t.projections[module].mapped != "" {
		return fmt.Errorf("read-only mapped table")
	}
	if err := t.checkRemoval(module, id, ""); err != nil {
		return err
	}
	err := t.project(module, id, true, changed(t.ExecContext(t.ctx, "DELETE FROM kp_records WHERE module=$1 AND id=$2 AND version=$3", module, id, version)))
	if err == nil && t.projections[module].count {
		return changed(t.ExecContext(t.ctx, "UPDATE kp_counts SET records=records-1 WHERE module=$1", module))
	}
	return err
}

func changed(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		return core.ErrConflict
	}
	return err
}

func (t transaction) Audit(e core.Event) error {
	b, err := json.Marshal(e)
	if err != nil {
		return err
	}
	_, err = t.ExecContext(t.ctx, "INSERT INTO kp_audit(module,id,event) VALUES($1,$2,$3)", e.Module, e.ID, string(b))
	return err
}

func indexKey(module, field string, unique bool) []byte {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s:%s:%t", module, field, unique)))
	return sum[:12]
}

// Fixed-scale canonical decimals are ordered by sign, digit count and
// magnitude. SQLite NUMERIC would silently round large adjacent amounts.
func sqliteDecimalOrder(field string, desc bool) string {
	asc, reverse := " ASC NULLS LAST, ", " DESC NULLS LAST, "
	if desc {
		asc, reverse = reverse, asc
	}
	v := "(data ->> " + field + ")"
	negative := "(" + v + " LIKE '-%')"
	neg := "CASE WHEN " + negative + " THEN " + v + " END"
	pos := "CASE WHEN NOT " + negative + " THEN " + v + " END"
	return negative + reverse + "length(" + neg + ")" + reverse + neg + reverse + "length(" + pos + ")" + asc + pos + asc
}
