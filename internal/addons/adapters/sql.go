package adapters

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"github.com/go-sql-driver/mysql"
	"github.com/sijms/go-ora/v2/network"
	"strconv"
	"strings"
	"sync"
	"time"
)

type SQL struct {
	DB            *sql.DB
	Engine, Scope string
	Unique        map[string][]string
	combinations  map[string][][]string
	indexed       map[string]map[string]bool
	protection    store.DocumentProtection
}
type Statements struct{ Create, Scan, Get, Insert, Update, Delete string }

func Dialect(engine string) (Statements, error) {
	typ, bind, create := "TEXT", "?", "CREATE TABLE"
	switch engine {
	case "mysql", "mariadb":
		typ = "LONGTEXT"
	case "oracle":
		typ, bind = "CLOB", ":p"
	case "sqlserver":
		typ, bind = "NVARCHAR(MAX)", "@p"
	case "cockroach", "postgis", "postgres":
		bind = "$"
	case "sqlite":
	default:
		return Statements{}, errUnsupported
	}
	replace := func(stmt string) string {
		if bind == "?" {
			return stmt
		}
		i := 0
		for strings.Contains(stmt, "?") {
			i++
			stmt = strings.Replace(stmt, "?", bind+strconv.Itoa(i), 1)
		}
		return stmt
	}
	return Statements{
		Create: create + " kp_documents (doc_key VARCHAR(64) PRIMARY KEY,bucket VARCHAR(64) NOT NULL,revision INTEGER NOT NULL,payload " + typ + " NOT NULL)",
		Scan:   replace("SELECT doc_key,bucket,revision,payload FROM kp_documents WHERE bucket=?"),
		Get:    replace("SELECT doc_key,bucket,revision,payload FROM kp_documents WHERE doc_key=?"),
		Insert: replace("INSERT INTO kp_documents (doc_key,bucket,revision,payload) VALUES (?,?,?,?)"),
		Update: replace("UPDATE kp_documents SET revision=?,payload=? WHERE doc_key=? AND revision=?"),
		Delete: replace("DELETE FROM kp_documents WHERE doc_key=? AND revision=?"),
	}, nil
}

// Install runs only for a fresh service schema with a migration principal.
func Install(ctx context.Context, db *sql.DB, engine string) error {
	plan, err := DocumentPlan(engine)
	if err != nil {
		return err
	}
	for _, stmt := range plan {
		if _, err = db.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

func DocumentPlan(engine string) ([]string, error) {
	q, err := Dialect(engine)
	if err != nil {
		return nil, err
	}
	if engine == "oracle" {
		// Deferred segment allocation on the first insert is incompatible
		// with a serializable Oracle transaction (ORA-08177).
		q.Create += " SEGMENT CREATION IMMEDIATE"
	}
	return []string{q.Create, "CREATE INDEX kp_documents_bucket ON kp_documents(bucket)"}, nil
}

type sqlStorage struct {
	ctx     context.Context
	tx      *sql.Tx
	q       Statements
	indexed map[string]map[string]bool
}

func (s SQL) unit(ctx context.Context, tx *sql.Tx, q Statements) transaction {
	return transaction{
		storage: sqlStorage{ctx, tx, q, s.indexed}, scope: s.Scope, unique: s.Unique,
		combinations: s.combinations, protection: s.protection,
	}
}

func (s SQL) Transaction(ctx context.Context, fn func(app.Tx) error) error {
	if s.DB == nil || s.Scope == "" {
		return errUnsupported
	}
	q, err := Dialect(s.Engine)
	if err != nil {
		return err
	}
	for attempt := 0; ; attempt++ {
		retry, err := s.attempt(ctx, fn, q)
		if !retry {
			return err
		}
		if attempt >= 3 {
			return app.ErrConflict
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After((5 * time.Millisecond) << attempt):
		}
	}
}

func (s SQL) attempt(ctx context.Context, fn func(app.Tx) error, q Statements) (retry bool, err error) {
	opts := &sql.TxOptions{Isolation: sql.LevelSerializable}
	if s.Engine == "oracle" {
		// go-ora requires default BeginTx options. Set the isolation level
		// on this transaction before the first read, write or callback.
		opts = nil
	}
	tx, err := s.DB.BeginTx(ctx, opts)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if s.Engine == "oracle" {
		if _, err := tx.ExecContext(ctx, "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"); err != nil {
			return false, err
		}
	}
	base := s.unit(ctx, tx, q)
	var repository app.Tx = base
	if s.Engine == "mysql" {
		var fence func() error
		if _, native := s.DB.Driver().(*mysql.MySQLDriver); native {
			// Acquire an exclusive InnoDB row lock before reading a series. Locking
			// on demand avoids serializing unrelated operations or preview reads.
			fence = sync.OnceValue(func() error {
				bucket := key("number-fence", s.Scope)
				_, err := tx.ExecContext(ctx, `INSERT INTO kp_documents (doc_key,bucket,revision,payload) VALUES (?,?,1,'{}') ON DUPLICATE KEY UPDATE revision=revision`, key(bucket, "lock"), bucket)
				return err
			})
		}
		repository = numberTransaction{base, fence}
	}
	if err = fn(repository); err != nil {
		// Never repeat a callback after an ambiguous commit or rollback.
		var vendor *network.OracleError
		var deadlock *mysql.MySQLError
		// The Microsoft driver's 1205 identifies the deadlock victim.
		// Only a confirmed rollback can be reported as a conflict.
		var server interface{ SQLErrorNumber() int32 }
		victim := s.Engine == "sqlserver" && errors.As(err, &server) && server.SQLErrorNumber() == 1205
		// InnoDB selects a transaction victim on 1213. A lock wait timeout
		// (1205) may only roll back one statement and must not be replayed.
		if victim || (s.Engine == "oracle" && errors.As(err, &vendor) && vendor.ErrCode == 8177) ||
			(s.Engine == "mysql" && errors.As(err, &deadlock) && deadlock.Number == 1213) {
			rollback := tx.Rollback()
			if ctx.Err() != nil {
				return false, ctx.Err()
			}
			if rollback != nil {
				return false, errors.Join(err, rollback)
			}
			if victim {
				return false, app.ErrConflict
			}
			return true, err
		}
		return false, err
	}
	return false, tx.Commit()
}
func (s sqlStorage) scan(bucket, id string) ([]document, error) {
	return s.search(bucket, id, nil)
}

// Keep this key byte-for-byte aligned with templates/core/db/indexKey.js.
// Values stay bound, and only validated declared column names enter the SQL.
func (s sqlStorage) search(bucket, id string, equal map[string]string) ([]document, error) {
	stmt, arg := s.q.Scan, bucket
	if id != "" {
		stmt, arg = s.q.Get, key(bucket, id)
	}
	args := s.bind(arg)
	for name, value := range equal {
		if !s.indexed[bucket][name] || !documentKeyName.MatchString(name) {
			continue
		}
		jsonValue := "JSON_EXTRACT(JSON_UNQUOTE(JSON_EXTRACT(payload,_utf8mb4'$.Payload')),_utf8mb4'$." + name + "')"
		text := "JSON_UNQUOTE(" + jsonValue + ")"
		k := "IF(JSON_TYPE(" + jsonValue + ")=_utf8mb4'NULL' OR " + jsonValue + " IS NULL,NULL,CONCAT(_utf8mb4'V',LEFT(HEX(" + text + "),286),_utf8mb4'!',SHA2(" + text + ",256)))"
		stmt += " AND CAST((CASE WHEN bucket=_utf8mb4'" + bucket + "' THEN " + k + " END) AS CHAR(352) CHARACTER SET ascii) COLLATE ascii_bin=CONCAT('V',LEFT(HEX(CONVERT(? USING utf8mb4)),286),'!',SHA2(CONVERT(? USING utf8mb4),256))"
		args = append(args, value, value)
	}
	rows, err := s.tx.QueryContext(s.ctx, stmt, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []document
	for rows.Next() {
		var raw, docKey, actual string
		var revision int
		if err = rows.Scan(&docKey, &actual, &revision, &raw); err != nil {
			return nil, err
		}
		var d document
		if json.Unmarshal([]byte(raw), &d) != nil || d.Revision != revision || d.Revision < 1 || d.ID == "" || key(bucket, d.ID) != docKey || bucket != actual || id != "" && d.ID != id {
			return nil, errUnsupported
		}
		list = append(list, d)
	}
	return list, rows.Err()
}
func (s sqlStorage) change(bucket string, d document, expected int, remove bool) error {
	id := key(bucket, d.ID)
	raw, err := json.Marshal(d)
	if err != nil {
		return err
	}
	var result sql.Result
	switch {
	case remove:
		result, err = s.exec(s.q.Delete, id, expected)
	case expected == 0:
		existing, e := s.scan(bucket, d.ID)
		if e != nil {
			return e
		}
		if len(existing) > 0 {
			return app.ErrConflict
		}
		result, err = s.exec(s.q.Insert, id, bucket, d.Revision, string(raw))
	default:
		result, err = s.exec(s.q.Update, d.Revision, string(raw), id, expected)
	}
	var duplicate *mysql.MySQLError
	if errors.As(err, &duplicate) && duplicate.Number == 1062 {
		return app.ErrConflict
	}
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return errors.New("database could not confirm affected rows")
	}
	if count != 1 {
		return app.ErrConflict
	}
	return nil
}

func (s sqlStorage) bind(args ...any) []any {
	if strings.Contains(s.q.Get, ":p1") || strings.Contains(s.q.Get, "@p1") {
		for i, v := range args {
			args[i] = sql.Named("p"+strconv.Itoa(i+1), v)
		}
	}
	return args
}
func (s sqlStorage) exec(stmt string, args ...any) (sql.Result, error) {
	return s.tx.ExecContext(s.ctx, stmt, s.bind(args...)...)
}

// Preview reads all migration inputs at one serializable snapshot without
// acquiring the numbering write fence or exposing a writable transaction.
func (s SQL) Preview(ctx context.Context, fn func(app.Reader) error) error {
	if s.Engine != "mysql" || s.DB == nil || s.Scope == "" {
		return errUnsupported
	}
	q, err := Dialect(s.Engine)
	if err != nil {
		return err
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable, ReadOnly: true})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	return fn(s.unit(ctx, tx, q).preview())
}
