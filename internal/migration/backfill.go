package migration

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

// Backfills are administrative changes in the target database. Only a new,
// non-sensitive scalar with a reviewed constant default can be populated.
// Missing keys form the work queue. Each batch is independently atomic.
func (p Project) batch(ctx context.Context, tx *sql.Tx, target string, before layout, require map[string]string, tenant string, out io.Writer, repair bool) error {
	actor := strings.TrimSpace(os.Getenv("KIMEPOP_MIGRATION_ACTOR"))
	if !p.maintenance.preview() && (actor == "" || len(actor) > 128) {
		return errors.New("set KIMEPOP_MIGRATION_ACTOR to the responsible operator ID")
	}
	batch := 100
	if v := os.Getenv("KIMEPOP_MIGRATION_BATCH"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 1000 {
			return errors.New("invalid migration batch size")
		}
		batch = n
	}
	key, field, ok := strings.Cut(target, ".")
	if !ok || !regexp.MustCompile("^[A-Za-z][A-Za-z0-9_]*$").MatchString(field) || before.Fields[target] != "" && before.Fields[target] != require[target] {
		return errors.New("backfill requires a newly declared field")
	}
	var m app.Module
	for _, mod := range p.Modules {
		if mod.Key == key {
			m = mod
		}
	}
	f, ok := m.Fields[field]
	if !ok || !documentScalar(m, f) {
		return errors.New("requires a public scalar in document storage")
	}
	predicate := "json_type(data,'$." + field + "') IS NULL"
	if p.Driver == "postgres" {
		predicate = "NOT (data ? '" + field + "')"
	}
	params := []any{key, batch}
	event := "MIGRATION_BACKFILL"
	value := f.Default
	if repair {
		if !eligibleBatch(m, f, true) {
			return errors.New("repair requires an optional unlink reference without derived values")
		}
		predicate = "(kp_records.data ->> '" + field + "') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM kp_records t WHERE t.module=$3 AND t.id=kp_records.data ->> '" + field + "')"
		params = append(params, f.To)
		event = "REFERENCE_UNLINKED"
		value = nil
	} else if !eligibleBatch(m, f, false) {
		return errors.New("backfill requires a public scalar with a valid default")
	}
	rows, err := tx.QueryContext(ctx, "SELECT id,version,data FROM kp_records WHERE module=$1 AND "+predicate+" ORDER BY id LIMIT $2", params...)
	if err != nil {
		return errors.New("cannot read backfill batch")
	}
	type item struct {
		id   string
		v    int
		data []byte
	}
	var items []item
	for rows.Next() {
		var r item
		if err = rows.Scan(&r.id, &r.v, &r.data); err != nil {
			rows.Close()
			return err
		}
		items = append(items, r)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	rows.Close()
	if review := p.maintenance; review != nil {
		review.Count = len(items)
		review.Batch = batch
		records := make([]any, 0, len(items))
		for _, r := range items {
			records = append(records, []any{r.id, r.v, digest(r.data)})
		}
		if approved, err := review.authorize(records); err != nil || !approved {
			return err
		}
	}
	for _, r := range items {
		var data app.Record
		if json.Unmarshal(r.data, &data) != nil || data == nil {
			return errors.New("invalid stored record")
		}
		now := time.Now().UTC().Format(time.RFC3339Nano)
		operator := app.Record{"userId": actor}
		data[field], data["version"], data["lastModifiedAt"], data["lastModifiedBy"] = value, r.v+1, now, operator
		raw, err := json.Marshal(data)
		if err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx, "UPDATE kp_records SET data=$1,version=version+1 WHERE module=$2 AND id=$3 AND version=$4", string(raw), key, r.id, r.v)
		if err != nil {
			return errors.New("backfill write failed")
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return app.ErrConflict
		}
		e := app.Event{Module: key, ID: r.id, Actor: operator, EventID: rand.Text(), Version: r.v + 1, OccurredAt: now, EventName: event, Metadata: app.Record{"field": field}}
		raw, err = json.Marshal(e)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO kp_audit(module,id,event) VALUES($1,$2,$3)", key, r.id, string(raw)); err != nil {
			return err
		}
		if p.Enterprise {
			msg := app.Message{SchemaVersion: 1, EventID: e.EventID, Name: e.EventName, Module: key, ID: r.id, Version: e.Version, OccurredAt: now, TenantID: tenant}
			raw, err = json.Marshal(msg)
			if err != nil {
				return err
			}
			if _, err = tx.ExecContext(ctx, "INSERT INTO kp_outbox(event_id,body) VALUES($1,$2)", e.EventID, string(raw)); err != nil {
				return err
			}
		}
	}
	if err = tx.Commit(); err != nil {
		return errors.New("batch commit failed, check state before resuming")
	}
	fmt.Fprintf(out, "committed %d rows for %s\n", len(items), target)
	return nil
}
