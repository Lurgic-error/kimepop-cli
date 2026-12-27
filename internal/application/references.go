package application

import (
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func ids(value any) []any {
	if value == nil {
		return nil
	}
	if list, ok := value.([]any); ok {
		return list
	}
	return []any{value}
}

// Check the entire value before reading any target, including array tails.
// The resolver reports business errors to hooks. Request validation uses
// the corresponding field diagnostic before entering the bulk read path.
func validReferenceShape(f schema.Field, input any) bool {
	if input == nil {
		return true
	}
	if !f.Array {
		_, ok := input.(string)
		return ok
	}
	list, ok := input.([]any)
	if !ok {
		return false
	}
	for _, v := range list {
		if _, ok := v.(string); !ok {
			return false
		}
	}
	return true
}

// PublicReferenceDetail excludes internal, conditional and masked fields
// even on a target the caller may otherwise read.
func (m Module) PublicReferenceDetail(key string) bool {
	f, declared := m.Fields[key]
	return (key == "status" || declared) && f.Public() && f.ReadPermission == "" && f.Mask == ""
}

// Permission to link a record does not imply permission to inspect it.
// Consult the target's normal lookup boundary only on a failed condition.
func (a Service) referenceDetail(actor Record, module, key string, row Record) bool {
	if text(actor, "userId") == "" {
		return false
	}
	for _, target := range a.modules {
		if target.Key != module {
			continue
		}
		if target.Authorize == nil || !a.canRead(Request{Module: target, Actor: actor, Grants: a.grants}, "find") {
			return false
		}
		if !target.PublicReferenceDetail(key) {
			return false
		}
		return target.Authorize(actor, "find", detached(row))
	}
	return false
}

// resolveReferences runs after type validation. A snapshot stays unchanged
// until its reference changes, including across unrelated PATCH requests.
func (a Service) resolveReferences(tx Reader, fields map[string]schema.Field, previous, next, actor Record) error {
	for _, name := range slices.Sorted(maps.Keys(fields)) {
		f := fields[name]
		if _, present := next[name]; previous == nil && !present {
			continue
		}
		refuse := func(message string) error { return Problem{Code: "BUSINESS_RULE_ERROR", Message: message, Field: name} }
		if !f.Checked() {
			continue
		}
		if !validReferenceShape(f, next[name]) {
			return refuse(name + " must be a string id")
		}
		changed := previous == nil || !reflect.DeepEqual(previous[name], next[name])
		if !changed && (f.Within == "" || reflect.DeepEqual(previous[f.Within], next[f.Within])) {
			continue
		}
		if changed {
			for local := range f.Copy {
				next[local] = nil
			}
		}
		for _, value := range ids(next[name]) {
			if changed && f.Array && previous != nil && (f.Within == "" || previous[f.Within] == next[f.Within]) && slices.Contains(ids(previous[name]), value) {
				continue
			}
			id := value.(string)
			target, err := tx.Get(f.To, id)
			if errors.Is(err, ErrNotFound) || err == nil && target["isArchived"] == true {
				if len(f.Status) > 0 || f.Within != "" {
					return refuse(name + " reference is unavailable")
				}
				return refuse(name + " " + id + " does not exist")
			}
			if err != nil {
				return err
			}
			status, _ := target["status"].(string)
			if len(f.Status) > 0 && !slices.Contains(f.Status, status) {
				if !a.referenceDetail(actor, f.To, "status", target) {
					return refuse(name + " reference is unavailable")
				}
				return refuse(name + " " + id + " must be " + strings.Join(f.Status, " or ") + " (is " + status + ")")
			}
			if f.Within != "" && !reflect.DeepEqual(target[f.Within], next[f.Within]) {
				if !a.referenceDetail(actor, f.To, f.Within, target) {
					return refuse(name + " reference is unavailable")
				}
				show := func(v any) string {
					if v == nil {
						return "null"
					}
					return fmt.Sprint(v)
				}
				return refuse(name + " " + id + " belongs to " + f.Within + " " + show(target[f.Within]) + ", not " + show(next[f.Within]))
			}
			if changed {
				for local, source := range f.Copy {
					next[local] = target[source]
				}
			}
		}
	}
	return nil
}

func (a Service) guard(tx Reader, module, id, action string) error {
	var holding []string
	entity := module
	for _, other := range a.modules {
		if err := guardPolymorphic(tx, other, module, id); err != nil {
			return err
		}
		if other.Key == module && other.Entity != "" {
			entity = other.Entity
		}
		names := []string{}
		for name, f := range other.Fields {
			if f.To == module {
				names = append(names, name)
			}
		}
		slices.Sort(names)
		for _, name := range names {
			f := other.Fields[name]
			if f.To != module || action == "archive" && f.OnArchive != "restrict" || action == "delete" && f.OnDelete == "allow" {
				continue
			}
			q := Query{Equal: map[string]string{}}
			if !f.Array {
				q.Equal[name] = id
			}
			if action == "archive" {
				q.Equal["isArchived"] = "false"
			}
			n := 0
			err := tx.Visit(other.Key, q, func(r Record) bool {
				if slices.Contains(ids(r[name]), any(id)) {
					n++
				}
				return true
			})
			if err != nil {
				return err
			}
			if n > 0 {
				label := other.Plural
				if label == "" {
					label = other.Key
				}
				if len(names) > 1 {
					label += " (" + name + ")"
				}
				holding = append(holding, fmt.Sprintf("%d %s", n, label))
			}
		}
	}
	if len(holding) > 0 {
		return rule(entity + " " + id + " is referenced by " + strings.Join(holding, ", "))
	}
	return nil
}

// Update copies inside the same serializable transaction as the source.
// Close each cursor before writing, and merge multiple refs to the same row.
func (a Service) syncCopies(tx Tx, source, id string, data, actor Record) error {
	for _, m := range a.modules {
		pending := map[string]Record{}
		originals := map[string]Record{}
		for name, f := range m.Fields {
			if f.To != source || f.Mode != "sync" {
				continue
			}
			for local := range f.Copy {
				dest := m.Fields[local]
				if schema.ReservedField(local, m.ID) || !dest.Internal || dest.InputOnly {
					return fmt.Errorf("syncCopies: invalid destination %q for %s", local, m.Key)
				}
			}
			err := tx.Visit(m.Key, Query{Equal: map[string]string{name: id, "isArchived": "false"}}, func(r Record) bool {
				key := r[m.ID].(string)
				if existing := pending[key]; existing != nil {
					r = existing
				}
				for local, field := range f.Copy {
					if !reflect.DeepEqual(data[field], r[local]) {
						if originals[key] == nil {
							originals[key] = maps.Clone(r)
						}
						r[local] = data[field]
						pending[key] = r
					}
				}
				return true
			})
			if err != nil {
				return err
			}
		}
		for key, r := range pending {
			now := time.Now().UTC().Format(time.RFC3339Nano)
			old := revision(r["version"])
			if old == 0 {
				return ErrConflict
			}
			if err := tx.SaveCopies(m.Key, key, old, r); err != nil {
				return err
			}
			if err := tx.Audit(Event{EventName: m.Prefix + "_COPIES_SYNCED", Module: m.Key, ID: key, Actor: actor, Version: old, OccurredAt: now}.snapshots(m, originals[key], r)); err != nil {
				return err
			}
		}
	}
	return nil
}

// Batch only reference reads for bulk creation. The cache is scoped to one
// transaction, never reused by another request or after a write to a target.
type prefetched struct {
	Tx
	records map[string]map[string]Record
}

func (b prefetched) Get(key, id string) (Record, error) {
	if rows, ok := b.records[key]; ok {
		if row := rows[id]; row != nil {
			return row, nil
		}
		return nil, ErrNotFound
	}
	return b.Tx.Get(key, id)
}

func (a Service) prefetch(tx Tx, m Module, items []Record) (Tx, error) {
	targets := map[string]map[string]bool{}
	for field, f := range m.Fields {
		if !f.Checked() {
			continue
		}
		for index, item := range items {
			input, ok := item[field]
			if !ok {
				input = f.Default
			}
			if !validReferenceShape(f, input) {
				return nil, Problem{Code: "BUSINESS_RULE_ERROR", Field: field, Message: fmt.Sprintf("%s must be a string id (item %d)", field, index)}
			}
			for _, v := range ids(input) {
				id := strings.TrimSpace(v.(string))
				if id == "" {
					continue
				}
				if targets[f.To] == nil {
					targets[f.To] = map[string]bool{}
				}
				targets[f.To][id] = true
			}
		}
	}
	if len(targets) == 0 {
		return tx, nil
	}
	batch := prefetched{Tx: tx, records: map[string]map[string]Record{}}
	for _, target := range a.modules {
		keys := targets[target.Key]
		if len(keys) == 0 {
			continue
		}
		rows := map[string]Record{}
		for group := range slices.Chunk(slices.Sorted(maps.Keys(keys)), 500) {
			err := tx.Visit(target.Key, Query{IDs: group}, func(r Record) bool { rows[text(r, target.ID)] = r; return true })
			if err != nil {
				return nil, err
			}
		}
		batch.records[target.Key] = rows
	}
	return batch, nil
}
