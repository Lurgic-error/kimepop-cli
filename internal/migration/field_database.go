package migration

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/addons/adapters"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

type fieldReview func(database, revision string, records []legacyNumber, save saveField) error

func (p Project) fieldDatabase(ctx context.Context, m app.Module, dsn string, apply, formulas bool, review fieldReview) error {
	if p.Driver == "sqlite" && dsn == "" {
		dsn = filepath.Join(p.Root, "app.db")
	}
	unavailable := errors.New("cannot verify migration database, check connection, scope and permissions")
	if dsn == "" {
		return unavailable
	}
	if formulas {
		if err := p.Run(ctx, []string{"diff"}, true, io.Discard); err != nil {
			return err
		}
	}
	if p.Driver == "mysql" || p.Driver == "mongodb" {
		err := p.documentDatabase(ctx, dsn, apply, func(database string, reader app.Reader) error {

			var rows []legacyNumber
			var revision string
			var err error
			if formulas {
				revision, rows, err = p.documentFormulaRows(m, reader)
			} else {
				err = reader.Visit(m.Key, app.Query{}, func(r app.Record) bool {
					id, _ := r[m.ID].(string)
					v, _ := r["version"].(float64)
					rows = append(rows, legacyNumber{id, int(v), r})
					return len(rows) <= 10000
				})
			}
			if err != nil || len(rows) > 10000 {
				return unavailable
			}
			return review(database, revision, rows, func(id string, v int, r app.Record, e app.Event) error {
				tx := reader.(app.Tx)
				if err := tx.Save(m.Key, id, v, r); err != nil {
					return err
				}
				return tx.Audit(e)
			})
		})
		if err != nil && !errors.Is(err, errStaleFields) && !errors.Is(err, errCSV) {
			return unavailable
		}
		return err
	}
	pg := p.Driver == "postgres"
	driver := p.Driver
	database := filepath.Base(dsn)
	if pg {
		driver = "pgx"
	} else if driver == "sqlite" {
		if _, err := os.Stat(dsn); err != nil || strings.ContainsAny(dsn, "?#") || strings.HasPrefix(dsn, "file:") {
			return unavailable
		}
	} else {
		return errors.New("unsupported migration database")
	}
	db, err := sql.Open(driver, dsn)
	if err != nil {
		return unavailable
	}
	defer db.Close()
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable, ReadOnly: !apply})
	if err != nil {
		return unavailable
	}
	defer tx.Rollback()
	if pg {
		if apply {
			if _, err = tx.ExecContext(ctx, "LOCK TABLE kp_records IN SHARE ROW EXCLUSIVE MODE"); err != nil {
				return unavailable
			}
		}
		if err = tx.QueryRowContext(ctx, "SELECT current_database()||'/'||current_schema()").Scan(&database); err != nil {
			return unavailable
		}
	}
	rev, err := p.numberScope(ctx, tx, "", "", m, "")
	if err != nil {
		return err
	}
	if rev != "" && !formulas {
		if err = p.Run(ctx, []string{"diff"}, true, io.Discard); err != nil {
			return err
		}
	}
	preserve, refresh, err := store.NumberMaintenance(ctx, tx, m, pg, "", "")
	if err != nil || store.VerifyProjection(ctx, tx, m.Module) != nil {
		return unavailable
	}
	records, _, _, err := readNumbers(ctx, tx, m, "")
	if err != nil {
		return unavailable
	}
	err = review(database, rev, records, func(id string, v int, r app.Record, e app.Event) error {
		if preserve.Held(m.Key, id) {
			return errors.New("record is on hold")
		}
		data, err := json.Marshal(r)
		if err != nil {
			return unavailable
		}
		result, err := tx.ExecContext(ctx, "UPDATE kp_records SET version=$1,data=$2 WHERE module=$3 AND id=$4 AND version=$5", v, string(data), m.Key, id, v-1)
		if err != nil {
			return unavailable
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return errStaleFields
		}
		data, err = json.Marshal(e)
		if err != nil {
			return unavailable
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO kp_audit(module,id,event) VALUES($1,$2,$3)", m.Key, id, string(data)); err != nil || refresh(id) != nil {
			return unavailable
		}
		return nil
	})
	if err != nil || !apply {
		return err
	}
	if err = tx.Commit(); err != nil {
		return errors.New("commit uncertain, preview again before retrying")
	}
	return nil
}

func (p Project) documentDatabase(ctx context.Context, dsn string, apply bool, run func(string, app.Reader) error) error {
	unavailable := errors.New("cannot access document database")
	if p.Enterprise || dsn == "" {
		return unavailable
	}
	var repo app.Repository
	var database string
	if p.Driver != "mongodb" {
		db, err := adapters.OpenDocument(ctx, p.Driver, dsn, p.Name, p.Modules)
		if err != nil {
			return unavailable
		}
		defer db.DB.Close()
		nameQuery := map[string]string{"mysql": "SELECT DATABASE()", "sqlserver": "SELECT DB_NAME()", "oracle": "SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA') FROM DUAL"}[p.Driver]
		if db.DB.QueryRowContext(ctx, nameQuery).Scan(&database) != nil {
			return unavailable
		}
		repo = db
	} else {
		db, err := adapters.OpenMongo(ctx, dsn, p.Name, p.Modules, false)
		if err != nil {
			return unavailable
		}
		defer db.Close()
		database = db.Collection.Database().Name()
		repo = db
	}
	read := func(reader app.Reader) error { return run(database, reader) }
	if !apply {
		snapshot, ok := repo.(interface {
			Preview(context.Context, func(app.Reader) error) error
		})
		if !ok {
			return unavailable
		}
		return snapshot.Preview(ctx, read)
	}
	return repo.Transaction(ctx, func(tx app.Tx) error { return read(tx) })
}
