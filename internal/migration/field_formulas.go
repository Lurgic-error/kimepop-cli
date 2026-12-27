package migration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"reflect"
	"slices"
	"strconv"

	"github.com/Lurgic-error/kimepop-cli/internal/addons/adapters"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// RecalculateFields is deliberately separate from corrections. The only
// possible assignments are compiled formula outputs and their provenance.
func (p Project) RecalculateFields(ctx context.Context, target, approval string) (FieldPlan, error) {
	return p.migrateFields(ctx, target, []byte("[]"), approval, nil, true)
}

var errFormula = errors.New("unsafe formula repair requires a custom migration")

func formulaOutput(f schema.Field) bool {
	// The Go compiler marks generated values internal and immutable to
	// prevent client assignment. The CLI separately checks the authored spec.
	if f.Computed != nil && f.Internal && f.Immutable {
		f.Internal = false
		f.Immutable = false
	}
	if f.Computed == nil || f.Computed.Virtual || f.Unique || f.Locked() || f.Default != nil || f.DynamicDefault != "" || len(f.Copy) > 0 {
		return false
	}
	f.Computed = nil
	return reviewable(f) && (f.Type == "decimal" || f.Type == "dateOnly")
}
func formulaOrder(m app.Module) ([]string, error) {
	if m.QueryPolicy != nil || len(m.Validators)+len(m.AccessRules)+len(m.Rules) > 0 || m.Authorize != nil || m.Apply != nil || m.Validate != nil || len(m.ManagedStatuses) > 0 || m.LockPublished || m.PrivacySubject != "" || m.MaterializedSummary {
		return nil, errFormula
	}
	order, err := m.DerivedOrder()
	if err != nil || len(order) == 0 {
		return nil, errFormula
	}
	for _, name := range order {
		f := m.Fields[name]
		if !formulaOutput(f) || f.Computed.Version > 9007199254740991 {
			return nil, errFormula
		}
		for _, idx := range m.Indexes {
			if idx.Options.Unique && slices.Contains(idx.Columns(), name) {
				return nil, errFormula
			}
		}
		for _, key := range append(slices.Clone(f.Computed.Args), name) {
			field := m.Fields[key]
			if field.Computed != nil && field.Internal && field.Immutable && slices.Contains(m.Calculations, key) {
				field.Internal = false
				field.Immutable = false
			}
			if !csvName.MatchString(key) || csvSecret.MatchString(key) || schema.ReservedField(key, m.ID) || !field.Public() || field.Locked() || field.Mask != "" || field.ReadPermission != "" || field.WritePermission != "" || field.Validator != "" || len(field.Copy)+len(field.VisibleWhen)+len(field.MutableWhen)+len(field.RequiredWhen) > 0 {
				return nil, errFormula
			}
		}
	}
	return order, nil
}

// Normalize JSON numbers for validation without changing untouched storage
// (SQL uses json.Number, document adapters use float64).
func formulaJSON(v any) (any, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var normalized any
	err = json.Unmarshal(raw, &normalized)
	return normalized, err
}
func recalculate(m app.Module, row app.Record) (app.Record, []fieldRow, error) {
	if status, _ := row["status"].(string); len(m.Statuses) > 0 && !slices.Contains(m.Statuses, status) {
		return nil, nil, errFormula
	}
	original, ok := row["metadata"].(app.Record)
	if !ok && row["metadata"] != nil {
		return nil, nil, errFormula
	}
	versions, _ := original["formulaVersions"].(app.Record)
	details, _ := original["calculations"].(app.Record)
	for key, values := range map[string]app.Record{"formulaVersions": versions, "calculations": details} {
		if original[key] != nil && values == nil {
			return nil, nil, errFormula
		}
		for name := range values {
			if !slices.Contains(m.Calculations, name) {
				return nil, nil, errFormula
			}
		}
	}
	work := app.Record{}
	for _, name := range m.Calculations {
		f := m.Fields[name]
		prior, _ := details[name].(app.Record)
		if f.Computed.Op == "tierCharge" {
			// A priced row must carry its original terms. An unpriced row
			// still needs its real creation time and all declared operands.
			if prior["ratePolicy"] == nil && (row[name] != nil || details[name] != nil || versions[name] != nil) {
				return nil, nil, errFormula
			}
			work["createdAt"] = row["createdAt"]
			work["metadata"] = app.Record{"calculations": details}
		} else if prior["ratePolicy"] != nil || prior["op"] == "tierCharge" {
			return nil, nil, errFormula
		}
		for _, key := range f.Computed.Args {
			dep := m.Fields[key]
			if dep.Computed != nil {
				continue
			}
			input, err := formulaJSON(row[key])
			if err != nil || input == nil || dep.Validate(input) != nil {
				return nil, nil, errFormula
			}
			work[key] = input
		}
	}
	if app.CalculateFormulas(m, work) != nil {
		return nil, nil, errFormula
	}
	patch := app.Record{}
	meta := work["metadata"].(app.Record)
	changes := []fieldRow{}
	for _, name := range m.Calculations {
		f := m.Fields[name]
		if f.Validate(work[name]) != nil {
			return nil, nil, errFormula
		}
		if prior, present := versions[name]; present {
			v, err := formulaJSON(prior)
			n, ok := v.(float64)
			if err != nil || !ok || n < 1 || n > float64(f.Computed.Version) || n != float64(int(n)) {
				return nil, nil, errFormula
			}
		}
		if before, ok := details[name]; ok {
			detail, valid := before.(app.Record)
			if !valid || detail["version"] == nil || fmt.Sprint(detail["version"]) != fmt.Sprint(versions[name]) {
				return nil, nil, errFormula
			}
		}
		prev, err := formulaJSON(details[name])
		if err != nil {
			return nil, nil, errFormula
		}
		next, err := formulaJSON(meta["calculations"].(app.Record)[name])
		if err != nil {
			return nil, nil, errFormula
		}
		// The effective version of a historical charge can predate today's
		// policy. Never replace its timestamp, original inputs or rate terms
		// by interpreting newer source declarations as historical evidence.
		effective := meta["formulaVersions"].(app.Record)[name]
		if row[name] == work[name] && fmt.Sprint(versions[name]) == fmt.Sprint(effective) && reflect.DeepEqual(prev, next) {
			continue
		}
		if f.Computed.Op == "tierCharge" && prev != nil {
			delete(prev.(app.Record), "result")
			delete(next.(app.Record), "result")
			if !reflect.DeepEqual(prev, next) {
				return nil, nil, errFormula
			}
		}
		if row["isArchived"] == true || row["status"] == "archived" {
			return nil, nil, errFormula
		}
		patch[name] = work[name]
		changes = append(changes, fieldRow{Field: name, Type: f.Type, Action: "Recalculate", Reason: fmt.Sprintf("Formula v%d", effective), Value: work[name]})
	}
	if len(changes) > 0 {
		updated := app.Record{}
		maps.Copy(updated, original)
		maps.Copy(updated, meta)
		patch["metadata"] = updated
	}
	return patch, changes, nil
}

// Bind document repairs to the same revision chain checked by migrate.
// The physical document key, public identifier and version must agree.
func (p Project) documentFormulaRows(m app.Module, reader app.Reader) (string, []legacyNumber, error) {
	root, err := os.OpenRoot(p.Root)
	if err != nil {
		return "", nil, err
	}
	defer root.Close()
	h, err := readHistory(root)
	if err != nil {
		return "", nil, err
	}
	log, err := adapters.ReadSchema(reader)
	if err != nil {
		return "", nil, err
	}
	for i, v := range log.Versions {
		if i >= len(h) || h[i].hash != v.Checksum || v.Contract != adapters.SchemaDigest(h[i].Schema.Fields) {
			return "", nil, errFormula
		}
	}
	documents, err := adapters.NumberRecords(reader, m.Key)
	if err != nil {
		return "", nil, err
	}
	rows := make([]legacyNumber, 0, len(documents))
	for _, id := range slices.Sorted(maps.Keys(documents)) {
		data := documents[id]
		raw, _ := data["version"].(json.Number)
		v, e := strconv.Atoi(string(raw))
		if e != nil || v < 1 || v >= 1<<31-1 {
			return "", nil, errFormula
		}
		rows = append(rows, legacyNumber{id, v, data})
	}
	bound, err := json.Marshal([]any{log, h})
	if err != nil {
		return "", nil, err
	}
	return digest(bound), rows, nil
}
