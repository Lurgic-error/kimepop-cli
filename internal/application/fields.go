package application

import (
	"maps"
	"math"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func normalize(f schema.Field, value any) any {
	if array, ok := value.([]any); ok && f.Array {
		f.Array = false
		for i, v := range array {
			array[i] = normalize(f, v)
		}
		return array
	}
	s, ok := value.(string)
	if !ok {
		return value
	}
	switch f.Type {
	case "date":
		for _, layout := range []string{time.RFC3339Nano, time.DateOnly} {
			if parsed, err := time.Parse(layout, s); err == nil {
				return parsed.UTC().Format("2006-01-02T15:04:05.000Z")
			}
		}
	case "ref":
		return strings.TrimSpace(s)
	case "number", "integer":
		if n, ok := decimalValue(s); ok {
			return n
		}
	case "boolean":
		if s == "true" || s == "false" {
			return s == "true"
		}
	}
	if (f.Type == "string" || f.Type == "email" || f.Type == "text") && (f.Trim == nil || *f.Trim) {
		s = strings.TrimSpace(s)
	}
	if f.Lowercase {
		s = strings.ToLower(s)
	}
	return s
}

func secretField(m Module, k string) bool {
	return m.Fields[k].Protected() || m.PrivacySubject != "" && m.Fields[k].Internal || k == "_id" || k == "__v" || m.IAM && (strings.HasPrefix(k, "_kp_") || k == "credentialRevision" || k == "passwordHash" || k == "refreshTokenHash" || k == "password")
}

func public(m Module, r Record, list bool) Record {
	out := detached(r)
	if out != nil {
		for _, key := range m.Calculations {
			f := m.Fields[key]
			if f.Computed.Virtual {
				delete(out, key)
				if v, err := f.Calculate(out); err == nil {
					out[key] = v
				}
			}
		}
	}
	for k := range out {
		f := m.Fields[k]
		if secretField(m, k) || !f.Visible(r) || f.InputOnly || list && f.InList != nil && !*f.InList {
			delete(out, k)
		}
	}
	return out
}

// Detached JSON objects protect the original request and stored revision
// when hooks edit nested snapshots. Preserve native numbers and timestamps.
func detached(r Record) Record {
	out := maps.Clone(r)
	for k, v := range out {
		out[k] = detachValue(v)
	}
	return out
}

func detachValue(v any) any {
	switch val := v.(type) {
	case Record:
		return detached(val)
	case []any:
		list := slices.Clone(val)
		for i, item := range list {
			list[i] = detachValue(item)
		}
		return list
	case []string:
		return slices.Clone(val)
	default:
		return v
	}
}

// Accept decimal text only. Go's ParseFloat also accepts hexadecimal
// floats and underscores that clients cannot send as JSON numbers.
var decimalText = regexp.MustCompile(`^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$`)

func decimalValue(raw string) (float64, bool) {
	s := strings.TrimSpace(raw)
	if !decimalText.MatchString(s) {
		return 0, false
	}
	n, err := strconv.ParseFloat(s, 64)
	return n, err == nil && !math.IsNaN(n) && !math.IsInf(n, 0)
}

type ValidationFailure struct {
	Definition schema.Validator
	Field      string
}

func (e ValidationFailure) Error() string { return "validation failed for " + e.Field }
func (e ValidationFailure) Unwrap() error { return invalidField(e.Field, e.Error()) }
func validateRules(m Module, previous, current Record) error {
	for name, f := range m.Fields {
		if f.Validator != "" && current[name] != nil {
			v := m.Validators[f.Validator]
			if !v.Accepts(current, current[name]) {
				return ValidationFailure{v, name}
			}
		}
		if len(f.MutableWhen) > 0 && previous != nil && !reflect.DeepEqual(previous[name], current[name]) && (!f.Mutable(previous) || !f.Mutable(current)) {
			return invalidField(name, name+" cannot be changed.")
		}
	}
	for _, rule := range m.Rules {
		count := 0
		for _, key := range rule.Fields {
			if v := current[key]; v != nil && v != "" {
				count++
			}
		}
		switch rule.Kind {
		case "nonOverlapping":
			continue
		case "exactlyOne":
			if count == 1 {
				continue
			}
		case "atMostOne":
			if count <= 1 {
				continue
			}
		case "atLeastOne":
			if count >= 1 {
				continue
			}
		case "before":
			if count < 2 || text(current, rule.Fields[0]) < text(current, rule.Fields[1]) {
				continue
			}
		}
		return invalidField(strings.Join(rule.Fields, ","), "Validation failed: "+rule.Kind)
	}
	return nil
}

// Check the full active scope inside the serializable write transaction.
// Never disclose the conflicting record or its owner.
func checkRanges(tx Reader, m Module, row Record) error {
	if row["isArchived"] == true {
		return nil
	}
	for _, ruleDef := range m.Rules {
		if ruleDef.Kind != "nonOverlapping" {
			continue
		}
		k := ruleDef.Fields[0]
		current, ok := row[k].(Record)
		if !ok {
			return invalidField(k, "Expected a date range")
		}
		q := Query{Equal: map[string]string{"isArchived": "false"}}
		for _, attr := range ruleDef.Fields[1:] {
			q.Equal[attr] = text(row, attr)
		}
		conflict := false
		err := tx.Visit(m.Key, q, func(other Record) bool {
			if other[m.ID] == row[m.ID] {
				return true
			}
			prior, ok := other[k].(Record)
			if !ok || text(prior, "start") <= text(current, "end") && text(current, "start") <= text(prior, "end") {
				conflict = true
			}
			return !conflict
		})
		if err != nil {
			return err
		}
		if conflict {
			return rule("The requested dates are unavailable.")
		}
	}
	return nil
}
