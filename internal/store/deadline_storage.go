package store

import (
	"context"
	"database/sql"
	"errors"
)

// DeadlineStorage rejects bound databases even if an operator omitted
// tenant environment settings. Activation may install storage only on a
// legacy, unmanaged database. On a managed service the reviewed migration
// owns both tables and the application continues to verify its full catalog.
func DeadlineStorage(ctx context.Context, db *sql.DB, postgres, activate, notices bool) (bool, error) {
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	invalid := errors.New("check the dedicated database and apply the reviewed deadline migration")
	exists := func(name string) (bool, error) {
		query := "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name=$1 AND type='table')"
		if postgres {
			query = "SELECT to_regclass($1) IS NOT NULL"
		}
		var ok bool
		err := tx.QueryRowContext(ctx, query, name).Scan(&ok)
		return ok, err
	}
	scope, err := exists("kp_scope")
	if err != nil {
		return false, err
	}
	if scope {
		var bound bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM kp_scope)").Scan(&bound); err != nil || bound {
			return false, invalid
		}
	}
	managed, err := exists("kp_migrations")
	if err != nil || !managed || !activate {
		return managed, err
	}
	if !scope {
		return false, invalid
	}
	var stamp, tenant, service string
	err = tx.QueryRowContext(ctx, "SELECT fingerprint,tenant,service FROM kp_migrations ORDER BY version DESC LIMIT 1").Scan(&stamp, &tenant, &service)
	if err != nil || tenant != "" || service != "" {
		return false, invalid
	}
	catalog, err := Catalog(ctx, tx, postgres)
	if err != nil || catalog != stamp {
		return false, invalid
	}
	if ready, err := exists("kp_job_queue"); err != nil || !ready {
		return false, invalid
	}
	if notices {
		if ready, err := exists("kp_deadline_receipts"); err != nil || !ready {
			return false, invalid
		}
	}
	return true, nil
}
