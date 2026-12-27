package store

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

const tenantModule = "_kp_tenant"

var errTenant = errors.New("invalid or inactive tenant profile")

type tenantReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func (db *DB) profile(ctx context.Context, r tenantReader) (app.TenantProfile, error) {
	var p app.TenantProfile
	if db.scope == nil {
		return p, nil
	}
	var raw []byte
	err := r.QueryRowContext(ctx, "SELECT data FROM kp_records WHERE module=$1 AND id=$2", tenantModule, "profile").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return p, nil
	}
	if err != nil {
		return p, err
	}
	if json.Unmarshal(raw, &p) != nil || p.Version < 1 || p.Tenant != db.scope.tenant || p.Service != db.scope.service {
		return p, errTenant
	}
	return p, nil
}
func (db *DB) activeTenant(ctx context.Context, r tenantReader) (app.TenantProfile, error) {
	p, err := db.profile(ctx, r)
	if err == nil && p.Version != 0 && p.State != "active" {
		err = errTenant
	}
	return p, err
}
func recordUsage(ctx context.Context, r tenantReader) (int64, error) {
	var n int64
	err := r.QueryRowContext(ctx, "SELECT COUNT(*) FROM kp_records WHERE substr(module,1,4)<>'_kp_'").Scan(&n)
	return n, err
}
func (db *DB) TenantInfo(ctx context.Context) (app.Record, error) {
	if db.scope == nil {
		return nil, errTenant
	}
	p, err := db.profile(ctx, db)
	if err != nil {
		return nil, err
	}
	n, err := recordUsage(ctx, db)
	return app.Record{"profile": p, "records": n}, err
}

// ConfigureTenant is a local maintenance operation with no HTTP route.
// Compare against the preceding version and commit the audit in the same tx.
func (db *DB) ConfigureTenant(ctx context.Context, raw []byte) error {
	var next app.TenantProfile
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if db.scope == nil || len(raw) > 65536 || schema.CheckJSON(raw) != nil || d.Decode(&next) != nil || next.Tenant != db.scope.tenant || next.Service != db.scope.service {
		return errTenant
	}
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelSerializable})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	previous, err := db.profile(ctx, tx)
	if err != nil {
		return err
	}
	if !next.ValidAfter(previous) || !next.ReconcileHolds(previous) {
		return errTenant
	}
	t := transaction{reads: db.newTracker(), projections: db.projections, protection: db.protection, Tx: tx, ctx: ctx, postgres: db.postgres}
	for _, h := range next.Holds {
		if _, err := t.Get(h.Module, h.ID); err != nil {
			return errTenant
		}
	}
	metadata := app.Record{"state": next.State, "previousState": previous.State}
	if len(next.Holds) > 0 {
		metadata["holds"] = next.Holds
	}
	if len(next.ReleaseHolds) > 0 {
		metadata["released"] = next.ReleaseHolds
	}
	next.ReleaseHolds = nil
	metadata["digest"] = app.Tag(next)
	var record app.Record
	encoded, err := json.Marshal(next)
	if err != nil || json.Unmarshal(encoded, &record) != nil {
		return errTenant
	}
	if err = t.Save(tenantModule, "profile", next.Version, record); err != nil {
		return err
	}
	if err = t.Audit(app.Event{Module: tenantModule, ID: "profile", EventID: rand.Text(), EventName: "TENANT_CONFIGURED", Version: next.Version, Reason: next.Reason, Actor: app.Record{"operator": next.Operator}, Metadata: metadata, OccurredAt: time.Now().UTC().Format(time.RFC3339Nano)}); err != nil {
		return err
	}
	return tx.Commit()
}
func (db *DB) tenantUnit(ctx context.Context, tx *sql.Tx) (transaction, error) {
	unit := transaction{reads: db.newTracker(), projections: db.projections, protection: db.protection, Tx: tx, ctx: ctx, postgres: db.postgres}
	p, err := db.activeTenant(ctx, tx)
	unit.reads.limit = p.RecordLimit
	unit.preservation = p.Preservation()
	if db.scope != nil {
		unit.reads.tenant = db.scope.tenant
	}
	return unit, err
}

func (db *DB) TenantRoles(ctx context.Context) (map[string][]string, error) {
	p, err := db.activeTenant(ctx, db)
	return p.Roles, err
}

// Check children in the same serializable transaction as the parent delete.
// Database cascades would otherwise bypass a newer attachment's own minimum.
func (t transaction) checkRemoval(module, id, file string) error {
	if t.preservation.Held(module, id) {
		return app.ErrPreserved
	}
	if t.preservation.Days == 0 || strings.HasPrefix(module, "_kp_") {
		return nil
	}
	row, err := t.Get(module, id)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	created, _ := row["createdAt"].(string)
	if t.preservation.Retain(created, now) {
		return app.ErrPreserved
	}
	// File storage is optional. A prior revision can have left attachments
	// even if the currently loaded module no longer accepts them.
	var exists bool
	lookup := "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='kp_files')"
	if t.postgres {
		lookup = "SELECT to_regclass('kp_files') IS NOT NULL"
	}
	if err := t.QueryRowContext(t.ctx, lookup).Scan(&exists); err != nil || !exists {
		return err
	}
	files, err := t.ListFiles(module, id)
	if err != nil {
		return err
	}
	for _, attachment := range files {
		if (file == "" || file == attachment.ID) && t.preservation.Retain(attachment.CreatedAt, now) {
			return app.ErrPreserved
		}
	}
	return nil
}

func (t transaction) Held(module, id string) bool { return t.preservation.Held(module, id) }
