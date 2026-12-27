package scaffold

import (
	"encoding/json"
	"errors"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

var samplePatterns = map[string]*regexp.Regexp{
	"email":      regexp.MustCompile(`(?i)[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}`),
	"phone":      regexp.MustCompile(`\+?[0-9]([ .()-]?[0-9]){8,14}\b`),
	"credential": regexp.MustCompile(`(?i)\b(bearer[ \t]+[\w.~-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[\w-]+\.[\w-]+\.[\w-]+)`),
}

// Only report schema names and detector labels, never source keys, values or
// row positions. Nested samples are attributed to their owning field.
func discover(m schema.Module, file string) ([]object, error) {
	rows, err := privacyInput[object](file)
	if err != nil {
		return nil, err
	}
	matches := map[string]map[string]bool{}
	var scan func(string, any)
	scan = func(field string, v any) {
		switch item := v.(type) {
		case string:
			for label, re := range samplePatterns {
				if re.MatchString(item) {
					if matches[field] == nil {
						matches[field] = map[string]bool{}
					}
					matches[field][label] = true
				}
			}
		case []any:
			for _, child := range item {
				scan(field, child)
			}
		case object:
			for _, child := range item {
				scan(field, child)
			}
		}
	}
	for _, row := range rows {
		if row == nil {
			return nil, errors.New("invalid record")
		}
		for k, v := range row {
			if _, ok := m.Fields[k]; ok {
				scan(k, v)
			}
		}
	}
	out := []object{}
	for _, k := range slices.Sorted(maps.Keys(matches)) {
		out = append(out, object{"field": k, "classification": sensitivity(k, m.Fields[k]), "detectors": slices.Sorted(maps.Keys(matches[k]))})
	}
	return out, nil
}

// Only one declared categorical dimension is released. Duplicates cannot
// inflate the threshold, and no grand total reveals suppressed cells.
func anonymousCounts(m schema.Module, o options) ([]object, error) {
	subject, ok := m.Fields[o.subject]
	group, exists := m.Fields[o.group]
	if !ok || !exists || o.subject == o.group || o.group == "count" || subject.Array || !subject.Public() || !slices.Contains([]string{"string", "ref", "objectId"}, subject.Type) ||
		group.Array || !group.Public() || sensitivity(o.group, group) != "unclassified" || !slices.Contains([]string{"boolean", "enum"}, group.Type) || len(group.Values) > 100 || o.minimum < 5 || o.minimum > 10000 {
		return nil, errors.New("expected a public identifier, a public category and a minimum of 5 to 10000")
	}
	rows, err := privacyInput[object](o.input)
	if err != nil {
		return nil, err
	}
	seen := map[string]any{}
	counts := map[any]int{}
	for _, row := range rows {
		id, _ := row[o.subject].(string)
		category := row[o.group]
		if id == "" || strings.TrimSpace(id) != id || subject.Validate(id) != nil || category == nil || group.Validate(category) != nil {
			return nil, errors.New("invalid subject or category")
		}
		if previous, ok := seen[id]; ok {
			if previous != category {
				return nil, errors.New("conflicting subject categories")
			}
			continue
		}
		seen[id] = category
		counts[category]++
	}
	out := []object{}
	add := func(v any) {
		if n := counts[v]; n >= o.minimum {
			out = append(out, object{o.group: v, "count": n})
			delete(counts, v)
		}
	}
	if group.Type == "boolean" {
		add(false)
		add(true)
	} else {
		for _, v := range group.Values {
			add(v)
		}
	}
	return out, nil
}

type processingActivity struct {
	Owner         string   `json:"owner"`
	Purpose       string   `json:"purpose"`
	Basis         string   `json:"basis"`
	Subjects      []string `json:"subjects"`
	Recipients    []string `json:"recipients"`
	RetentionDays int      `json:"retentionDays"`
	Fields        []string `json:"fields"`
}

var registerCode = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$`)

func processingRegister(m schema.Module, file string) ([]object, error) {
	activities, err := privacyInput[processingActivity](file)
	if err != nil {
		return nil, err
	}
	if len(activities) < 1 || len(activities) > 1000 {
		return nil, errors.New("expected 1 to 1000 processing activities")
	}
	covered := map[string]bool{}
	out := []object{}
	for _, a := range activities {
		if len(a.Fields) == 0 || len(a.Subjects) == 0 || len(a.Recipients) == 0 || a.RetentionDays < 1 || a.RetentionDays > 36500 {
			return nil, errors.New("invalid processing scope or retention")
		}
		for _, code := range slices.Concat([]string{a.Owner, a.Purpose, a.Basis}, a.Subjects, a.Recipients) {
			if !registerCode.MatchString(code) {
				return nil, errors.New("use non-personal register codes")
			}
		}
		labels := map[string]string{}
		for _, k := range a.Fields {
			f, ok := m.Fields[k]
			if !ok || labels[k] != "" {
				return nil, errors.New("unknown or duplicate processing field")
			}
			covered[k] = true
			labels[k] = sensitivity(k, f)
		}
		out = append(out, object{"module": m.Key, "activity": a, "classifications": labels})
	}
	if len(covered) != len(m.Fields) {
		return nil, errors.New("register omits declared fields")
	}
	return out, nil
}

// anonymousRelease projects only approved categories. No subject identifier,
// original row order, suppressed-cell count or stable per-person tag survives.
func anonymousRelease(m schema.Module, o options) ([]object, error) {
	groups := strings.Split(o.group, ",")
	invalid := errors.New("expected a public subject and one to four distinct public categories")
	subject, ok := m.Fields[o.subject]
	if !ok || subject.Array || !subject.Public() || !slices.Contains([]string{"string", "ref", "objectId"}, subject.Type) || len(groups) > 4 || o.minimum < 5 || o.minimum > 10000 {
		return nil, invalid
	}
	for i, k := range groups {
		f, ok := m.Fields[k]
		if !ok || k == o.subject || slices.Contains(groups[:i], k) || f.Array || !f.Public() || sensitivity(k, f) != "unclassified" || f.ReadPermission != "" || !slices.Contains([]string{"boolean", "enum"}, f.Type) || len(f.Values) > 100 {
			return nil, invalid
		}
	}
	rows, err := privacyInput[object](o.input)
	if err != nil {
		return nil, err
	}
	seen := map[string]string{}
	counts := map[string]int{}
	projections := map[string]object{}
	for _, r := range rows {
		id, _ := r[o.subject].(string)
		if id == "" || strings.TrimSpace(id) != id || subject.Validate(id) != nil {
			return nil, invalid
		}
		projection := object{}
		for _, k := range groups {
			if r[k] == nil || m.Fields[k].Validate(r[k]) != nil {
				return nil, invalid
			}
			projection[k] = r[k]
		}
		raw, err := json.Marshal(projection)
		if err != nil {
			return nil, invalid
		}
		key := string(raw)
		if prior, ok := seen[id]; ok {
			if prior != key {
				return nil, errors.New("conflicting subject categories")
			}
			continue
		}
		seen[id] = key
		counts[key]++
		projections[key] = projection
	}
	result := []object{}
	for _, k := range slices.Sorted(maps.Keys(counts)) {
		if n := counts[k]; n >= o.minimum {
			for range n {
				result = append(result, projections[k])
			}
		}
	}
	return result, nil
}
