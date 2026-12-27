package store

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func migrateNumbers(ctx context.Context, tx ddlExecutor, m app.Module) error {
	for _, f := range m.Fields {
		if f.Numbering == nil {
			continue
		}
		for _, stmt := range []string{
			`CREATE TABLE IF NOT EXISTS kp_sequences(module TEXT NOT NULL,field TEXT NOT NULL,pattern TEXT NOT NULL,value BIGINT NOT NULL,PRIMARY KEY(module,field,pattern))`,
			`CREATE TABLE IF NOT EXISTS kp_number_register(module TEXT NOT NULL,field TEXT NOT NULL,reference TEXT NOT NULL,record_id TEXT NOT NULL,issued_at TEXT NOT NULL,PRIMARY KEY(module,field,reference),UNIQUE(module,field,record_id))`,
		} {
			if _, err := tx.ExecContext(ctx, stmt); err != nil {
				return err
			}
		}
		break
	}
	return nil
}

func (t transaction) Allocate(module, field, id, pattern, now string, n schema.Numbering) (string, error) {
	var value int64
	err := t.QueryRowContext(t.ctx, `INSERT INTO kp_sequences(module,field,pattern,value) VALUES($1,$2,$3,$4)
 ON CONFLICT(module,field,pattern) DO UPDATE SET value=kp_sequences.value+1 WHERE kp_sequences.value<9223372036854775807 RETURNING value`, module, field, pattern, max(1, n.Start)).Scan(&value)
	if err != nil {
		return "", err
	}
	ref := strings.Replace(pattern, "{number}", fmt.Sprintf("%0*d", n.Width, value), 1)
	_, err = t.ExecContext(t.ctx, `INSERT INTO kp_number_register(module,field,reference,record_id,issued_at) VALUES($1,$2,$3,$4,$5)`, module, field, ref, id, now)
	return ref, err
}

// NumberMaintenance binds the same tenant preservation rules and projection
// updater as a normal write without bootstrapping or decrypting any records.
func NumberMaintenance(ctx context.Context, tx *sql.Tx, m app.Module, pg bool, tenant, service string) (app.Preservation, func(string) error, error) {
	db := &DB{postgres: pg}
	if tenant != "" {
		WithScope(tenant, service)(db)
	}
	profile, err := db.activeTenant(ctx, tx)
	if err != nil {
		return app.Preservation{}, nil, err
	}
	layout, _, err := projectionFor(m.Module, pg)
	if err != nil {
		return app.Preservation{}, nil, err
	}
	t := transaction{Tx: tx, ctx: ctx, projections: map[string]projection{m.Key: layout}}
	return profile.Preservation(), func(id string) error { return t.project(m.Key, id, false, nil) }, nil
}
