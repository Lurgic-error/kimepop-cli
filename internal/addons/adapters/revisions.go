package adapters

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"github.com/sijms/go-ora/v2/network"
)

// The module-name grammar never admits this namespace. Each registration or
// reversal is a new entry. No record or earlier entry is overwritten.
const revisionModule = "!schema-revisions"

type SchemaVersion struct {
	Checksum, Contract, Time string
}

type SchemaLog struct {
	Versions []SchemaVersion
	Entries  int
}

func DocumentFields(modules []app.Module) (map[string]string, error) {
	fields, err := store.FieldSignatures(modules)
	if err != nil {
		return nil, err
	}
	for _, m := range modules {
		// Even an empty module has a stable identity in a document store.
		fields["module:"+m.Key] = "module " + m.ID
	}
	return fields, nil
}

func SchemaDigest(fields map[string]string) string {
	// Sorted keys and unambiguous JSON framing are shared with the revision CLI.
	return key("schema", canonicalFields(fields))
}

func canonicalFields(fields map[string]string) string {
	raw, _ := json.Marshal(fields)
	return string(raw)
}

func schemaDigest(v string) bool {
	if len(v) != 64 {
		return false
	}
	_, err := hex.DecodeString(v)
	return err == nil
}

func ReadSchema(r app.Reader) (SchemaLog, error) {
	var log SchemaLog
	var invalid bool
	err := r.Visit(revisionModule, app.Query{}, func(row app.Record) bool {
		log.Entries++
		sum, _ := row["checksum"].(string)
		contract, _ := row["contract"].(string)
		at, _ := row["time"].(string)
		_, e := time.Parse(time.RFC3339Nano, at)
		invalid = e != nil || row["entry"] != fmt.Sprintf("%012d", log.Entries) || !schemaDigest(sum) || !schemaDigest(contract)
		n := len(log.Versions)
		switch row["operation"] {
		case "apply":
			invalid = invalid || row["revision"] != float64(n+1)
			log.Versions = append(log.Versions, SchemaVersion{sum, contract, at})
		case "rollback":
			invalid = invalid || n < 2 || row["revision"] != float64(n) || log.Versions[n-1].Checksum != sum || log.Versions[n-1].Contract != contract
			if !invalid {
				log.Versions = log.Versions[:n-1]
			}
		default:
			invalid = true
		}
		return !invalid
	})
	if err != nil || invalid {
		return SchemaLog{}, errors.New("invalid schema revision history")
	}
	return log, nil
}

func RegisterSchema(tx app.Tx, entry, revision int, op, checksum, contract string) error {
	at := time.Now().UTC().Format(time.RFC3339Nano)
	id := fmt.Sprintf("%012d", entry)
	row := app.Record{"entry": id, "revision": revision, "operation": op, "checksum": checksum, "contract": contract, "time": at}
	if err := tx.Save(revisionModule, id, 1, row); err != nil {
		return err
	}
	return tx.Audit(app.Event{Module: revisionModule, ID: id, Version: 1, EventID: rand.Text(), EventName: "SCHEMA_" + strings.ToUpper(op), OccurredAt: at, Entity: row})
}

// Unversioned installations retain their original startup behaviour. Once a
// contract has been applied, a stale binary must not serve the new schema.
func CheckSchema(ctx context.Context, repo interface {
	Preview(context.Context, func(app.Reader) error) error
}, modules []app.Module) error {
	fields, err := DocumentFields(modules)
	if err != nil {
		return err
	}
	return repo.Preview(ctx, func(r app.Reader) error {
		log, err := ReadSchema(r)
		if err != nil {
			return err
		}
		if n := len(log.Versions); n > 0 && log.Versions[n-1].Contract != SchemaDigest(fields) {
			return errors.New("schema revision differs from the service")
		}
		return nil
	})
}

// Oracle has its own transaction statement. SQL Server supports serializable
// snapshots via BeginTx but the driver need not accept a read-only flag.
func (s ManagedSQL) Preview(ctx context.Context, fn func(app.Reader) error) error {
	if s.Engine == "mysql" {
		return s.SQL.Preview(ctx, fn)
	}
	if s.DB == nil || s.Scope == "" || (s.Engine != "oracle" && s.Engine != "sqlserver") {
		return errUnsupported
	}
	q, err := Dialect(s.Engine)
	if err != nil {
		return err
	}
	var tx *sql.Tx
	if s.Engine == "oracle" {
		tx, err = s.oracleSnapshot(ctx)
	} else {
		tx, err = s.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	}
	if err != nil {
		return err
	}
	defer tx.Rollback()
	return fn(s.unit(ctx, tx, q).preview())
}

// Immediately after DDL, Oracle can reject an old read-only snapshot with
// ORA-01466. Check the service guard before exposing a reader. Only that
// first read can be retried, and only after a confirmed rollback.
func (s ManagedSQL) oracleSnapshot(ctx context.Context) (*sql.Tx, error) {
	until := time.Now().Add(2 * time.Second)
	for attempt := 0; ; attempt++ {
		tx, err := s.DB.BeginTx(ctx, nil)
		if err != nil {
			return nil, err
		}
		if _, err = tx.ExecContext(ctx, "SET TRANSACTION READ ONLY"); err != nil {
			return nil, errors.Join(err, tx.Rollback())
		}
		err = guardVersion(tx.QueryRowContext(ctx, oracleGuardRead))
		if err == nil {
			return tx, nil
		}
		if rollback := tx.Rollback(); rollback != nil || ctx.Err() != nil {
			return nil, errors.Join(err, rollback, ctx.Err())
		}
		var vendor *network.OracleError
		delay := 100 * time.Millisecond << attempt
		if attempt >= 4 || delay >= time.Until(until) || !errors.As(err, &vendor) || vendor.ErrCode != 1466 {
			return nil, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(delay):
			if !time.Now().Before(until) {
				return nil, err
			}
		}
	}
}
