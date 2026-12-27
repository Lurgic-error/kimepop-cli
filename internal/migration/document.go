package migration

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/addons/adapters"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

func (p Project) document() bool {
	return !p.Enterprise && slices.Contains([]string{"mongodb", "mysql", "sqlserver", "oracle"}, p.Driver)
}

// Document adapters keep typed records inside a stable physical container.
// Applying a version validates every stored document, then commits its contract
// and audit together. No operator-supplied statement is ever executed.
func (p Project) documentPlan() (layout, error) {
	fields, err := adapters.DocumentFields(p.Modules)
	if err != nil {
		return layout{}, err
	}
	bases, err := baseSignatures(p.Modules)
	return layout{Project: p.Name, Driver: p.Driver, Fields: fields, Bases: bases}, err
}

func (p Project) executeDocument(ctx context.Context, h []revision, cmd string, out io.Writer) error {
	if d := os.Getenv("DB_DRIVER"); d != "" && d != p.Driver {
		return errors.New("DB_DRIVER differs from project database")
	}
	var result bytes.Buffer
	write := cmd == "apply" || cmd == "rollback" || cmd == "prune-receipts"
	dsn := os.Getenv("DATABASE_URL")
	err := p.documentDatabase(ctx, dsn, write, func(database string, r app.Reader) error {
		// A driver may repeat a callback after an aborted transaction.
		result.Reset()
		fmt.Fprintln(&result, "database", database)
		if p.receiptReview != "" {
			scope, err := p.documentReceiptScope(dsn, database)
			if err != nil {
				return err
			}
			p.receiptScope = scope
		}
		return p.reviseDocuments(r, h, cmd, &result)
	})
	if err != nil {
		return err
	}
	_, err = io.Copy(out, &result)
	return err
}

func (p Project) reviseDocuments(r app.Reader, h []revision, cmd string, out io.Writer) error {
	log, err := adapters.ReadSchema(r)
	if err != nil {
		return err
	}
	applied := len(log.Versions)
	for i, v := range log.Versions {
		if i >= len(h) || v.Checksum != h[i].hash || v.Contract != adapters.SchemaDigest(h[i].Schema.Fields) {
			return errors.New("migration checksum, scope or version mismatch")
		}
		fmt.Fprintln(out, "applied", h[i].filename(), v.Checksum, v.Time)
	}
	if cmd == "receipts" || cmd == "prune-receipts" {
		if applied != len(h) {
			return errors.New("pending migrations")
		}
		if p.receiptReview != "" {
			return p.reviewDocumentReceipts(r, log, out)
		}
		prune := cmd == "prune-receipts"
		active, expired, err := adapters.DocumentReceipts(r, time.Now().Unix(), prune)
		if err != nil {
			return errors.New("receipt maintenance unavailable")
		}
		if prune {
			fmt.Fprintln(out, "pruned", expired)
		} else {
			fmt.Fprintln(out, "active", active, "expired", expired)
		}
		return nil
	}
	if len(h) == 0 && cmd != "check" {
		fmt.Fprintln(out, "Unversioned document schema. Run migrate create baseline to track changes.")
		return nil
	}
	for _, v := range h[applied:] {
		fmt.Fprintln(out, "pending", v.filename(), v.hash)
	}
	if cmd == "status" {
		return nil
	}
	if cmd != "apply" && cmd != "check" && applied != len(h) {
		return errors.New("pending migrations")
	}
	if applied > 0 && len(h)-applied > 1 {
		return errors.New("apply pending revisions in order with matching source")
	}
	var added map[string]bool
	if cmd == "rollback" || cmd == "rollback-check" {
		if _, err = documentUndo(h); err != nil {
			return err
		}
		added = addedNames(h)
	}
	review, err := newSchemaReview(log)
	if err != nil {
		return err
	}
	count := 0
	for _, m := range p.Modules {
		var invalid error
		err = adapters.VisitStored(r, m.Key, func(row app.Record) bool {
			if invalid = review.observe(m.Key, row); invalid != nil {
				return false
			}
			if unsafeUndo(m.Key, row, added) {
				invalid = errors.New("new fields contain data, restore a reviewed snapshot instead")
				return false
			}
			count++
			invalid = checkRecord(m, row)
			return invalid == nil
		})
		if err != nil {
			return errors.New("cannot validate stored documents")
		}
		if invalid != nil {
			return invalid
		}
	}
	if err := review.finish(out, cmd == "check" || cmd == "rollback-check"); err != nil {
		return err
	}
	if cmd == "check" || cmd == "rollback-check" {
		fmt.Fprintln(out, "checked", count, "records")
		return nil
	}
	if cmd == "verify" || cmd == "apply" && applied == len(h) {
		fmt.Fprintln(out, "verified", h[len(h)-1].hash)
		return nil
	}
	tx, ok := r.(app.Tx)
	if !ok {
		return errors.New("expected a write transaction")
	}
	from := applied
	if cmd == "rollback" {
		from--
	}
	for _, v := range h[from:] {
		log.Entries++
		if err = adapters.RegisterSchema(tx, log.Entries, v.Version, cmd, v.hash, adapters.SchemaDigest(v.Schema.Fields)); err != nil {
			return errors.New("could not register schema change")
		}
		fmt.Fprintln(out, cmd, v.filename())
	}
	return nil
}

func addedNames(h []revision) map[string]bool {
	before, after := h[len(h)-2].Schema, h[len(h)-1].Schema
	added := map[string]bool{}
	known := map[string]bool{}
	for name := range before.Fields {
		if module, _, ok := strings.Cut(name, "."); ok {
			known[module] = true
		} else if strings.HasPrefix(name, "module:") {
			known[strings.TrimPrefix(name, "module:")] = true
		}
	}
	for name := range after.Fields {
		if _, ok := before.Fields[name]; !ok {
			added[name] = true
			// Older SQL manifests did not name modules separately. When
			// ownership is ambiguous, keep any rows with only system fields.
			if module, _, ok := strings.Cut(name, "."); ok && !known[module] {
				added["module:"+module] = true
			}
		}
	}
	return added
}

func unsafeUndo(module string, row map[string]any, added map[string]bool) bool {
	if len(added) == 0 {
		return false
	}
	if added["module:"+module] {
		return true
	}
	for k := range row {
		if added[module+"."+k] {
			return true
		}
	}
	return false
}

func documentUndo(h []revision) ([]string, error) {
	if len(h) < 2 || len(h[len(h)-1].Schema.Require) > 0 {
		return nil, errors.New("restore the earlier source and a separate database snapshot")
	}
	changes := addedNames(h)
	if len(changes) == 0 {
		return nil, errors.New("no reversible changes")
	}
	var steps []string
	for _, key := range slices.Sorted(maps.Keys(changes)) {
		steps = append(steps, "Retire unused "+strings.Replace(key, "module:", "module ", 1))
	}
	return steps, nil
}
