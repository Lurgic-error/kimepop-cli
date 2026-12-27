package adapters

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// ValidateDocument rejects features that depend on optional repository ports.
// Use the same checks when compiling a spec and when opening a generated API.
func ValidateDocument(m schema.Module, engine ...string) error {
	extended := len(engine) == 1 && (engine[0] == "mysql" || engine[0] == "mongodb")
	if m.IAM && (!extended || (m.Key != "users" && m.Key != "roles" && m.Key != "sessions")) {
		return errors.New("local identity requires managed IAM modules on MySQL or MongoDB")
	}
	if m.Enterprise || m.Storage != "" && m.Storage != "document" || len(m.Indexes) > 0 && !extended || len(m.ActorIndexes) > 0 {
		return errors.New("requires standard document storage with supported indexes")
	}
	if err := ValidateCombinations(m); err != nil {
		return err
	}
	if (m.Files || m.AuditTrail) && !extended || (m.IdempotencySeconds != 0 || m.UsesCommandReceipts()) && (!extended || m.IAM) || m.ReplicaReads || m.QueryPolicy != nil && m.QueryPolicy.Summary {
		return errors.New("files, audit history, idempotency, replica reads and summaries require an extended repository")
	}
	for name, f := range m.Fields {
		if f.ExactMatch || encryptedProperty(f.Properties) {
			return fmt.Errorf("field %s requires unsupported encrypted search or nested protection", name)
		}
		if f.Type == "encrypted" && (!extended || f.Array || f.Index || f.Unique || f.OneToOne ||
			f.Searchable || f.Filterable != nil && *f.Filterable || f.InList != nil && *f.InList ||
			f.Default != nil || f.DynamicDefault != "" || f.Example != nil || f.Computed != nil) {
			return fmt.Errorf("field %s requires a scalar write-only encrypted field on MySQL or MongoDB", name)
		}
		if (f.Type == "sequence") != (f.Numbering != nil) || f.Numbering != nil && !extended {
			return fmt.Errorf("field %s requires numbering support", name)
		}
	}
	for name, a := range m.CustomActions {
		if a.Async || a.ConsentNotice != "" {
			return fmt.Errorf("action %s requires durable delivery or consent storage", name)
		}
	}
	return nil
}

func encryptedProperty(properties map[string]schema.Field) bool {
	for _, f := range properties {
		if f.Type == "encrypted" || encryptedProperty(f.Properties) {
			return true
		}
	}
	return false
}

func Connect(ctx context.Context, engine, dsn string) (*sql.DB, error) {
	if (engine != "sqlserver" && engine != "oracle" && engine != "mysql") || dsn == "" {
		return nil, errUnsupported
	}
	db, err := sql.Open(engine, dsn)
	if err != nil {
		return nil, errors.New("invalid database configuration")
	}
	db.SetMaxOpenConns(10)
	db.SetMaxIdleConns(2)
	db.SetConnMaxLifetime(30 * time.Minute)
	if err = db.PingContext(ctx); err != nil {
		db.Close()
		return nil, errors.New("database unavailable")
	}
	return db, nil
}

func OpenDocument(ctx context.Context, engine, dsn, scope string, modules []app.Module) (ManagedSQL, error) {
	repo := SQL{Engine: engine, Scope: scope, Unique: map[string][]string{}}
	if scope == "" {
		return ManagedSQL{}, errUnsupported
	}
	repo.combinations = map[string][][]string{}
	repo.indexed = map[string]map[string]bool{}
	for _, m := range modules {
		if err := ValidateDocument(m.Module, engine); err != nil {
			return ManagedSQL{}, err
		}
		repo.combinations[m.Key] = uniqueCombinations(m.Module)
		if engine == "mysql" {
			repo.indexed[key("record", scope, m.Key)] = documentIndexFields(m.Module)
		}
		for name, f := range m.Fields {
			if f.Unique || f.OneToOne {
				repo.Unique[m.Key] = append(repo.Unique[m.Key], name)
			}
		}
	}
	var err error
	repo.protection, err = store.ProtectDocuments(ctx, modules)
	if err != nil {
		return ManagedSQL{}, err
	}
	db, err := Connect(ctx, engine, dsn)
	if err != nil {
		return ManagedSQL{}, err
	}
	repo.DB = db
	if err = VerifyDocument(ctx, db, engine); err != nil {
		db.Close()
		return ManagedSQL{}, err
	}
	return ManagedSQL{repo}, nil
}

func (s SQL) PingContext(ctx context.Context) error {
	if s.DB == nil {
		return errUnsupported
	}
	rows, err := s.DB.QueryContext(ctx, "SELECT doc_key,bucket,revision,payload FROM kp_documents WHERE 1=0")
	if err != nil {
		return err
	}
	return rows.Close()
}

func documentExists(ctx context.Context, db *sql.DB, engine string) (bool, error) {
	var count int
	q := "SELECT COUNT(*) FROM sys.tables WHERE object_id=OBJECT_ID('kp_documents','U')"
	if engine == "oracle" {
		q = "SELECT COUNT(*) FROM all_tables WHERE owner=SYS_CONTEXT('USERENV','CURRENT_SCHEMA') AND table_name='KP_DOCUMENTS'"
	} else if engine == "mysql" {
		q = "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='kp_documents'"
	} else if engine != "sqlserver" {
		return false, errUnsupported
	}
	err := db.QueryRowContext(ctx, q).Scan(&count)
	return count == 1, err
}

// ApplyDocument never drops or rewrites existing tables. Oracle commits DDL
// implicitly. A partial installation must be reviewed before retrying.
func ApplyDocument(ctx context.Context, db *sql.DB, engine string) error {
	exists, err := documentExists(ctx, db, engine)
	if err != nil {
		return err
	}
	if !exists {
		plan, err := ManagedPlan(engine)
		if err != nil {
			return err
		}
		for _, stmt := range plan {
			if _, err := db.ExecContext(ctx, stmt); err != nil {
				return err
			}
		}
	}
	return VerifyDocument(ctx, db, engine)
}

func VerifyDocument(ctx context.Context, db *sql.DB, engine string) error {
	var q string
	switch engine {
	case "mysql":
		q = `SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='kp_documents' AND is_nullable='NO'
    AND ((column_name IN ('doc_key','bucket') AND data_type='varchar' AND character_maximum_length=64)
      OR (column_name='revision' AND data_type='int') OR (column_name='payload' AND data_type='longtext'))
    AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='kp_documents' AND engine='InnoDB')
    AND EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='kp_documents'
      AND index_name='PRIMARY' GROUP BY index_name HAVING COUNT(*)=1 AND MAX(column_name)='doc_key')
    AND EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='kp_documents'
      AND index_name='kp_documents_bucket' AND seq_in_index=1 AND column_name='bucket')`
	case "oracle":
		q = `SELECT COUNT(*) FROM all_tab_columns c WHERE c.owner=SYS_CONTEXT('USERENV','CURRENT_SCHEMA') AND table_name='KP_DOCUMENTS' AND nullable='N' AND
 ((column_name IN ('DOC_KEY','BUCKET') AND data_type='VARCHAR2' AND char_length=64)
 OR (column_name='REVISION' AND data_type='NUMBER' AND data_scale=0)
 OR (column_name='PAYLOAD' AND data_type='CLOB'))
 AND EXISTS (SELECT 1 FROM all_constraints p JOIN all_cons_columns k ON p.owner=k.owner AND p.constraint_name=k.constraint_name
 WHERE p.owner=c.owner AND p.table_name=c.table_name AND p.constraint_type='P' AND p.status='ENABLED'
 GROUP BY p.constraint_name HAVING COUNT(*)=1 AND MAX(k.column_name)='DOC_KEY')
 AND EXISTS (SELECT 1 FROM all_ind_columns i JOIN all_indexes x ON i.index_owner=x.owner AND i.index_name=x.index_name
 WHERE i.table_owner=c.owner AND i.table_name=c.table_name AND i.index_name='KP_DOCUMENTS_BUCKET' AND i.column_name='BUCKET' AND i.column_position=1 AND x.status='VALID')`
	case "sqlserver":
		q = `SELECT COUNT(*) FROM sys.columns c WHERE c.object_id=OBJECT_ID('kp_documents','U') AND c.is_nullable=0 AND
 ((c.name IN ('doc_key','bucket') AND TYPE_NAME(c.user_type_id)='varchar' AND c.max_length=64)
 OR (c.name='revision' AND TYPE_NAME(c.user_type_id)='int')
 OR (c.name='payload' AND TYPE_NAME(c.user_type_id)='nvarchar' AND c.max_length=-1))
 AND EXISTS (SELECT 1 FROM sys.indexes i JOIN sys.index_columns k ON i.object_id=k.object_id AND i.index_id=k.index_id
 WHERE i.object_id=c.object_id AND i.is_primary_key=1 AND i.is_disabled=0 AND k.key_ordinal>0
 GROUP BY i.index_id HAVING COUNT(*)=1 AND MAX(COL_NAME(k.object_id,k.column_id))='doc_key')
 AND EXISTS (SELECT 1 FROM sys.indexes i JOIN sys.index_columns k ON i.object_id=k.object_id AND i.index_id=k.index_id
 WHERE i.object_id=c.object_id AND i.name='kp_documents_bucket' AND i.is_disabled=0 AND k.key_ordinal=1 AND COL_NAME(k.object_id,k.column_id)='bucket')`
	default:
		return errUnsupported
	}
	var n int
	if err := db.QueryRowContext(ctx, q).Scan(&n); err != nil {
		return err
	}
	if n != 4 {
		return errors.New("missing or incompatible document schema")
	}
	return (ManagedSQL{SQL{DB: db, Engine: engine}}).PingContext(ctx)
}

// ManagedSQL uses a private service schema. A single reserved row serializes
// bounded Oracle transactions across instances. All ordinary keys are SHA-256
// hex strings, so application data can never address the guard.
type ManagedSQL struct{ SQL }

const oracleGuardInsert = "INSERT INTO kp_documents (doc_key,bucket,revision,payload) VALUES ('kp_service_lock','kp_control',1,'{}')"
const oracleGuardRead = "SELECT revision FROM kp_documents WHERE doc_key='kp_service_lock' AND bucket='kp_control'"

func ManagedPlan(engine string) ([]string, error) {
	plan, err := DocumentPlan(engine)
	if engine == "oracle" {
		plan = append(plan, oracleGuardInsert)
	}
	return plan, err
}

func (s ManagedSQL) PingContext(ctx context.Context) error {
	if err := s.SQL.PingContext(ctx); err != nil {
		return err
	}
	if s.Engine != "oracle" {
		return nil
	}
	return guardVersion(s.DB.QueryRowContext(ctx, oracleGuardRead))
}

func guardVersion(row *sql.Row) error {
	var version int
	if err := row.Scan(&version); err != nil {
		return err
	}
	if version != 1 {
		return errors.New("incompatible service lock")
	}
	return nil
}

func (s ManagedSQL) Transaction(ctx context.Context, fn func(app.Tx) error) error {
	if s.Engine != "oracle" {
		return s.SQL.Transaction(ctx, fn)
	}
	if s.DB == nil || s.Scope == "" {
		return errUnsupported
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Oracle serializable snapshots can fail at segment growth even without
	// concurrent writes. Take the service lock before any application reads.
	if err = guardVersion(tx.QueryRowContext(ctx, oracleGuardRead+" FOR UPDATE WAIT 5")); err != nil {
		return err
	}
	q, err := Dialect(s.Engine)
	if err != nil {
		return err
	}
	if err = fn(s.unit(ctx, tx, q)); err != nil {
		return err
	}
	return tx.Commit()
}

// ValidateCombinations restricts adapter enforcement to ordinary scalar keys.
// The storage adapter separately enforces unique combinations on every write.
func ValidateCombinations(m schema.Module) error {
	bad := errors.New("document indexes support up to eight public scalar columns")
	if len(m.Indexes) > 32 {
		return bad
	}
	for _, index := range m.Indexes {
		o := index.Options
		if o.Sparse || o.Collation != nil || len(o.Partial) > 0 || len(index.Fields) == 0 || len(index.Fields) > 8 {
			return bad
		}
		for name, dir := range index.Fields {
			f, ok := m.Fields[name]
			if !ok || !f.Public() || f.Array || f.ReadPermission != "" || f.WritePermission != "" || (dir != 1 && dir != -1) {
				return bad
			}
			switch f.Type {
			case "string", "text", "enum", "integer", "number", "boolean", "date", "dateOnly", "timestamp", "decimal", "percentage", "ref", "uuid", "email", "phone", "url", "bigInteger":
			default:
				return bad
			}
		}
	}
	return nil
}
func uniqueCombinations(m schema.Module) [][]string {
	var keys [][]string
	for _, i := range m.Indexes {
		if i.Options.Unique {
			keys = append(keys, i.Columns())
		}
	}
	return keys
}

var documentKeyName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,62}$`)

// Only declared public scalars may be materialized alongside the payload.
// True means a text equality can safely narrow a scan before the application
// evaluates the complete predicate, permissions and requested sort order.
func documentIndexFields(m schema.Module) map[string]bool {
	fields := map[string]bool{}
	add := func(name string) {
		f := m.Fields[name]
		if !documentKeyName.MatchString(name) || !f.Public() || f.Array || f.ReadPermission != "" || f.WritePermission != "" {
			return
		}
		switch f.Type {
		case "string", "text", "enum", "date", "dateOnly", "timestamp", "decimal", "percentage", "ref", "uuid", "email", "phone", "url", "bigInteger":
			fields[name] = true
		case "integer", "number", "boolean":
			fields[name] = false
		}
	}
	for _, idx := range m.Indexes {
		for k := range idx.Fields {
			add(k)
		}
	}
	for k, f := range m.Fields {
		if f.Unique || f.Index {
			add(k)
		}
	}
	return fields
}
