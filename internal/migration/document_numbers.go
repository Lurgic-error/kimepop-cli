package migration

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strconv"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/addons/adapters"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

// Document profiles keep metadata, register entries, counters and audits in
// private buckets owned by the same service. Never accept an application- or
// operator-supplied record ID in place of the persisted document identity.
func (p Project) documentNumbers(ctx context.Context, initial NumberPlan, m app.Module, field, dsn, approval, actor string) (NumberPlan, error) {
	if p.Enterprise || m.IAM || m.Enterprise {
		return initial, errors.New("unsupported document migration scope")
	}
	raw, err := json.Marshal(m.Spec)
	if err != nil {
		return initial, errors.New("cannot check the module revision")
	}
	revision := digest(raw)
	stale := errors.New("blocked or changed since review, preview again")
	var plan NumberPlan
	err = p.documentDatabase(ctx, dsn, approval != "", func(database string, reader app.Reader) error {
		// Driver retries run a fresh review. Never accumulate rows across attempts.
		plan = initial
		plan.Database = database
		documents, err := adapters.NumberRecords(reader, m.Key)
		if err != nil {
			return err
		}
		if len(documents) > 10000 {
			return errors.New("review exceeds limit")
		}
		records := make([]legacyNumber, 0, len(documents))
		for _, id := range slices.Sorted(maps.Keys(documents)) {
			row := documents[id]
			version, _ := row["version"].(json.Number)
			v, err := strconv.Atoi(string(version))
			if err != nil || v < 1 || v >= 1<<31-1 {
				return errors.New("invalid document revision")
			}
			records = append(records, legacyNumber{id, v, row})
		}
		owners, counters, err := adapters.ReadNumberSeries(reader, m.Key, field)
		if err != nil {
			return err
		}
		pending, err := p.reviewNumbers(&plan, m, field, records, owners, counters, app.Preservation{}, dsn, "", "", revision)
		if err != nil || approval == "" {
			return err
		}
		if approval != plan.Approval {
			return stale
		}
		tx, ok := reader.(app.Tx)
		if !ok {
			return errors.New("missing write transaction")
		}
		for _, counter := range plan.Counters {
			if err := adapters.RaiseNumberCounter(tx, m.Key, field, counter.Pattern, counter.value); err != nil {
				return err
			}
		}
		now := time.Now().UTC().Format(time.RFC3339Nano)
		for _, item := range plan.Rows {
			row, ok := pending[item.ID]
			if !ok {
				continue
			}
			if owners[item.ID] == "" {
				if err := adapters.RegisterNumber(tx, m.Key, field, item.ID, item.Reference, now); err != nil {
					return err
				}
			}
			change := markNumber(m.Key, field, row, item, now, actor, approval)
			if err := tx.Save(m.Key, row.ID, row.Version+1, row.Data); err != nil {
				return err
			}
			if err := tx.Audit(change); err != nil {
				return err
			}
		}
		return nil
	})
	if errors.Is(err, stale) {
		return initial, stale
	}
	if err != nil {
		if approval != "" {
			return initial, errors.New("cannot confirm database write, preview again before retrying")
		}
		return initial, errors.New("cannot verify database, check scope, permissions, register integrity and the 10,000 record limit")
	}
	if approval != "" {
		plan.Applied, plan.Approval = plan.Changes, ""
	}
	return plan, nil
}
