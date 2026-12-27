package analytics

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"maps"
	"math"
	"slices"
	"strings"
	"unicode/utf8"
)

// QuerySet evaluates over an already scoped result. Never pass raw storage
// records here. Fields are the caller's approved scalar projection.
type QuerySet struct {
	fields []string
	load   func() ([]Row, error)
	steps  int
}
type Predicate struct {
	field, op string
	value     any
	terms     []Predicate
	members   map[any]bool
}
type Measure struct{ Op, Field string }

func Where(field, op string, value any) Predicate {
	if op == "in" {
		values, ok := value.([]any)
		if !ok || len(values) > 1000 {
			return Predicate{}
		}
		// Snapshot the supplied slice now. Integer and JSON number keys
		// must compare the same way as exact matches and joins.
		members := make(map[any]bool, len(values))
		for _, v := range values {
			key, ok := scalar(v)
			if !ok {
				return Predicate{}
			}
			members[key] = true
		}
		return Predicate{field: field, op: op, members: members}
	}
	return Predicate{field: field, op: op, value: value}
}
func All(p ...Predicate) Predicate { return Predicate{op: "all", terms: slices.Clone(p)} }
func Any(p ...Predicate) Predicate { return Predicate{op: "any", terms: slices.Clone(p)} }
func Not(p Predicate) Predicate    { return Predicate{op: "not", terms: []Predicate{p}} }

func scalar(v any) (any, bool) {
	switch n := v.(type) {
	case nil, bool:
		return n, true
	case string:
		return n, utf8.ValidString(n)
	case int:
		return scalar(float64(n))
	case int64:
		return scalar(float64(n))
	case float64:
		return n, math.Abs(n) <= 9007199254740991
	}
	return nil, false
}
func compare(a, b any) (int, bool) {
	x, ok := scalar(a)
	if !ok {
		return 0, false
	}
	y, ok := scalar(b)
	if !ok {
		return 0, false
	}
	if x == y {
		return 0, true
	}
	if x == nil {
		return 1, true
	}
	if y == nil {
		return -1, true
	}
	switch v := x.(type) {
	case float64:
		n, ok := y.(float64)
		return cmp.Compare(v, n), ok
	case string:
		s, ok := y.(string)
		return strings.Compare(v, s), ok
	case bool:
		_, ok := y.(bool)
		if v {
			return 1, ok
		}
		return -1, ok
	}
	return 0, false
}

func (p Predicate) valid(q QuerySet, depth int, budget *int) bool {
	*budget--
	if depth > 8 || *budget < 0 {
		return false
	}
	if p.terms != nil {
		if len(p.terms) == 0 {
			return false
		}
		for _, child := range p.terms {
			if !child.valid(q, depth+1, budget) {
				return false
			}
		}
		return true
	}
	if !slices.Contains(q.fields, p.field) {
		return false
	}
	_, ok := scalar(p.value)
	switch p.op {
	case "exact":
		return ok
	case "isnull":
		_, b := p.value.(bool)
		return b
	case "gt", "gte", "lt", "lte":
		_, b := p.value.(bool)
		return ok && !b && p.value != nil
	case "contains", "icontains", "startswith", "endswith":
		_, s := p.value.(string)
		return s && ok
	case "in":
		return p.members != nil
	}
	return false
}
func (p Predicate) matches(r Row) bool {
	v := r[p.field]
	switch p.op {
	case "not":
		return !p.terms[0].matches(r)
	case "all", "any":
		for _, child := range p.terms {
			if child.matches(r) == (p.op == "any") {
				return p.op == "any"
			}
		}
		return p.op == "all"
	case "isnull":
		return (v == nil) == p.value.(bool)
	case "in":
		key, ok := scalar(v)
		return ok && p.members[key]
	case "contains", "icontains", "startswith", "endswith":
		s, ok := v.(string)
		if !ok {
			return false
		}
		sub := p.value.(string)
		switch p.op {
		case "startswith":
			return strings.HasPrefix(s, sub)
		case "endswith":
			return strings.HasSuffix(s, sub)
		case "icontains":
			return strings.Contains(strings.ToLower(s), strings.ToLower(sub))
		}
		return strings.Contains(s, sub)
	}
	n, ok := compare(v, p.value)
	if !ok || v == nil && p.op != "exact" {
		return false
	}
	switch p.op {
	case "gt":
		return n > 0
	case "gte":
		return n >= 0
	case "lt":
		return n < 0
	case "lte":
		return n <= 0
	}
	return n == 0
}

func validColumns(fields []string) bool {
	if len(fields) == 0 || len(fields) > 256 {
		return false
	}
	for i, k := range fields {
		// Keep projections portable to the browser and Node.js.
		switch k {
		case "constructor", "toString", "toLocaleString", "valueOf", "isPrototypeOf", "propertyIsEnumerable", "hasOwnProperty":
			return false
		}
		if !ident.MatchString(k) || slices.Contains(fields[:i], k) {
			return false
		}
	}
	return true
}
func subset(r Row, fields []string) Row {
	result := make(Row, len(fields))
	for _, key := range fields {
		result[key] = r[key]
		// JSON grouping keys must preserve numeric equality for signed zero.
		if n, ok := r[key].(float64); ok && n == 0 {
			result[key] = 0.0
		}
	}
	return result
}
func Query(rows []Row, fields ...string) QuerySet {
	keys := slices.Clone(fields)
	if len(rows) > 10000 || !validColumns(keys) {
		return QuerySet{}
	}
	// Freeze the approved fields before handing a lazy branch to another caller.
	snapshot := make([]Row, len(rows))
	for i, r := range rows {
		if r == nil {
			return QuerySet{}
		}
		snapshot[i] = subset(r, keys)
		for _, v := range snapshot[i] {
			if _, ok := scalar(v); !ok {
				return QuerySet{}
			}
		}
	}
	return QuerySet{fields: keys, load: func() ([]Row, error) {
		out := make([]Row, len(snapshot))
		for i, r := range snapshot {
			out[i] = maps.Clone(r)
		}
		return out, nil
	}}
}
func (q QuerySet) List() ([]Row, error) {
	if q.load == nil {
		return nil, errInput
	}
	return q.load()
}
func (q QuerySet) Count() (int, error)   { rows, e := q.List(); return len(rows), e }
func (q QuerySet) Exists() (bool, error) { n, e := q.Count(); return n > 0, e }
func (q QuerySet) First() (Row, error) {
	rows, e := q.List()
	if len(rows) == 0 {
		return nil, e
	}
	return rows[0], e
}

// Last uses the current snapshot order, including any slice.
func (q QuerySet) Last() (Row, error) {
	rows, err := q.List()
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return rows[len(rows)-1], nil
}

func (q QuerySet) Get(filter ...Predicate) (Row, error) {
	if len(filter) > 1 {
		return nil, errInput
	}
	if len(filter) == 1 {
		q = q.Filter(filter[0])
	}
	rows, err := q.List()
	if err != nil {
		return nil, err
	}
	switch len(rows) {
	case 0:
		return nil, sql.ErrNoRows
	case 1:
		return rows[0], nil
	default:
		return nil, ErrMultipleRows
	}
}

func (q QuerySet) ValuesList(field string) ([]any, error) {
	if !slices.Contains(q.fields, field) {
		return nil, errInput
	}
	rows, err := q.List()
	if err != nil {
		return nil, err
	}
	out := make([]any, len(rows))
	for i, row := range rows {
		out[i] = row[field]
	}
	return out, nil
}

// InBulk indexes approved records by a unique string identifier. A join
// that repeats the identifier must be resolved before building the index.
func (q QuerySet) InBulk(field string) (map[string]Row, error) {
	if !slices.Contains(q.fields, field) {
		return nil, errInput
	}
	rows, err := q.List()
	if err != nil {
		return nil, err
	}
	out := make(map[string]Row, len(rows))
	for _, row := range rows {
		id, ok := row[field].(string)
		if !ok || strings.TrimSpace(id) == "" || out[id] != nil {
			return nil, errInput
		}
		out[id] = row
	}
	return out, nil
}

func (q QuerySet) step(fields []string, fn func([]Row) ([]Row, error)) QuerySet {
	if q.load == nil || q.steps >= 64 || !validColumns(fields) {
		return QuerySet{}
	}
	return QuerySet{fields: fields, steps: q.steps + 1, load: func() ([]Row, error) {
		rows, err := q.List()
		if err != nil {
			return nil, err
		}
		return fn(rows)
	}}
}
func (q QuerySet) Filter(p Predicate) QuerySet {
	budget := 128
	if !p.valid(q, 0, &budget) {
		return QuerySet{}
	}
	return q.step(q.fields, func(rows []Row) ([]Row, error) {
		return slices.DeleteFunc(rows, func(r Row) bool { return !p.matches(r) }), nil
	})
}
func (q QuerySet) Having(p Predicate) QuerySet { return q.Filter(p) }
func (q QuerySet) Aggregate(measures map[string]Measure) QuerySet {
	return q.GroupBy().Aggregate(measures)
}
func (q QuerySet) Exclude(p Predicate) QuerySet { return q.Filter(Not(p)) }
func (q QuerySet) Values(fields ...string) QuerySet {
	keys := slices.Clone(fields)
	for _, k := range keys {
		if !slices.Contains(q.fields, k) {
			return QuerySet{}
		}
	}
	return q.step(keys, func(rows []Row) ([]Row, error) {
		for i, row := range rows {
			rows[i] = subset(row, keys)
		}
		return rows, nil
	})
}
func (q QuerySet) Slice(start, end int) QuerySet {
	if start < 0 || start > end || end > 10000 {
		return QuerySet{}
	}
	return q.step(q.fields, func(rows []Row) ([]Row, error) { return rows[min(len(rows), start):min(len(rows), end)], nil })
}

// Only validated scalar values reach this point. JSON preserves the
// distinction between numeric and string keys and sorts map keys.
func rowKey(row Row) string {
	raw, _ := json.Marshal(row)
	return string(raw)
}

func distinctRows(rows []Row) []Row {
	seen := make(map[string]bool, len(rows))
	return slices.DeleteFunc(rows, func(row Row) bool {
		key := rowKey(row)
		if seen[key] {
			return true
		}
		seen[key] = true
		return false
	})
}

func (q QuerySet) Distinct() QuerySet {
	return q.step(q.fields, func(rows []Row) ([]Row, error) { return distinctRows(rows), nil })
}

// Count both evaluated branches before eliminating duplicates or nulls.
func (q QuerySet) combine(other QuerySet, run func([]Row, []Row) []Row) QuerySet {
	q.steps += other.steps
	return q.step(q.fields, func(left []Row) ([]Row, error) {
		right, err := other.List()
		if err != nil {
			return nil, err
		}
		if len(left)+len(right) > 10000 {
			return nil, errInput
		}
		return run(left, right), nil
	})
}

// Union keeps the first appearance of each distinct row, left side first.
func (q QuerySet) Union(other QuerySet) QuerySet {
	if !slices.Equal(q.fields, other.fields) {
		return QuerySet{}
	}
	return q.combine(other, func(left, right []Row) []Row {
		return distinctRows(append(left, right...))
	})
}

// Intersection returns distinct left rows also present on the right.
func (q QuerySet) Intersection(other QuerySet) QuerySet { return q.selectSet(other, true) }

// Difference returns distinct left rows absent from the right.
func (q QuerySet) Difference(other QuerySet) QuerySet { return q.selectSet(other, false) }

func (q QuerySet) selectSet(other QuerySet, present bool) QuerySet {
	if !slices.Equal(q.fields, other.fields) {
		return QuerySet{}
	}
	return q.combine(other, func(left, right []Row) []Row {
		index := make(map[string]bool, len(right))
		for _, row := range right {
			index[rowKey(row)] = true
		}
		return slices.DeleteFunc(left, func(row Row) bool {
			key := rowKey(row)
			if index[key] != present {
				return true
			}
			// A selected key cannot match a second time.
			index[key] = !present
			return false
		})
	})
}

// InQuery retains all matching left rows in order. Null keys never match,
// and repeated right keys never multiply results.
func (q QuerySet) InQuery(field string, other QuerySet, otherField string) QuerySet {
	if !slices.Contains(q.fields, field) || !slices.Contains(other.fields, otherField) {
		return QuerySet{}
	}
	return q.combine(other, func(left, right []Row) []Row {
		index := make(map[any]bool, len(right))
		for _, row := range right {
			if value, _ := scalar(row[otherField]); value != nil {
				index[value] = true
			}
		}
		return slices.DeleteFunc(left, func(row Row) bool {
			value, _ := scalar(row[field])
			return !index[value]
		})
	})
}

func (q QuerySet) OrderBy(fields ...string) QuerySet {
	keys := slices.Clone(fields)
	if len(keys) == 0 || len(keys) > 256 {
		return QuerySet{}
	}
	seen := make(map[string]bool, len(keys))
	for _, term := range keys {
		k := strings.TrimPrefix(term, "-")
		if seen[k] || !slices.Contains(q.fields, k) {
			return QuerySet{}
		}
		seen[k] = true
	}
	return q.step(q.fields, func(rows []Row) ([]Row, error) {
		var err error
		slices.SortStableFunc(rows, func(a, b Row) int {
			for _, term := range keys {
				k := strings.TrimPrefix(term, "-")
				n, ok := compare(a[k], b[k])
				if !ok {
					err = errInput
					return 0
				}
				if n == 0 {
					continue
				}
				if k != term && a[k] != nil && b[k] != nil {
					return -n
				}
				return n
			}
			return 0
		})
		if err != nil {
			return nil, err
		}
		return rows, nil
	})
}

// Window returns rows in the requested stable order. Partition keys reset
// the running state even when the partitions are interleaved. Only a running
// sum accepts a measure field. Ties use the full order tuple.
func (q QuerySet) Window(alias, op string, partition, order []string, field string) QuerySet {
	if len(partition) > 0 && !validColumns(partition) {
		return QuerySet{}
	}
	parts := slices.Clone(partition)
	for _, p := range parts {
		if !slices.Contains(q.fields, p) {
			return QuerySet{}
		}
	}
	switch op {
	case "running_sum":
		if !slices.Contains(q.fields, field) {
			return QuerySet{}
		}
	case "rank", "dense_rank", "row_number":
		if field != "" {
			return QuerySet{}
		}
	default:
		return QuerySet{}
	}
	sorted := q.OrderBy(order...)
	if sorted.load == nil {
		return QuerySet{}
	}
	keys := slices.Clone(order)
	for i, k := range keys {
		keys[i] = strings.TrimPrefix(k, "-")
	}
	return sorted.step(slices.Concat(q.fields, []string{alias}), func(rows []Row) ([]Row, error) {
		type state struct {
			position, rank, dense int
			last                  string
			sum                   float64
			seen                  bool
		}
		groups := map[string]state{}
		for _, r := range rows {
			key := rowKey(subset(r, parts))
			st := groups[key]
			st.position++
			switch op {
			case "row_number":
				r[alias] = st.position
			case "running_sum":
				if r[field] != nil {
					value, _ := scalar(r[field])
					n, ok := value.(float64)
					if !ok {
						return nil, errInput
					}
					st.sum += n
					if _, ok := scalar(st.sum); !ok {
						return nil, errInput
					}
					st.seen = true
				}
				r[alias] = nil
				if st.seen {
					r[alias] = st.sum
				}
			default:
				tie := rowKey(subset(r, keys))
				if st.last != tie {
					st.last = tie
					st.rank = st.position
					st.dense++
				}
				r[alias] = st.rank
				if op == "dense_rank" {
					r[alias] = st.dense
				}
			}
			groups[key] = st
		}
		return rows, nil
	})
}

// Join expects a many-to-one relation. Duplicate non-null target keys fail.
func (q QuerySet) Join(other QuerySet, local, remote string, projection map[string]string, left bool) QuerySet {
	if !slices.Contains(q.fields, local) || !slices.Contains(other.fields, remote) || len(projection) == 0 {
		return QuerySet{}
	}
	// Count both branches, including repeated self-joins. Limiting only
	// the left chain would allow exponentially many evaluations.
	q.steps += other.steps
	aliases := maps.Clone(projection)
	for _, key := range aliases {
		if !slices.Contains(other.fields, key) {
			return QuerySet{}
		}
	}
	return q.step(slices.Concat(q.fields, slices.Sorted(maps.Keys(aliases))), func(rows []Row) ([]Row, error) {
		targets, err := other.List()
		if err != nil {
			return nil, err
		}
		index := map[any]Row{}
		for _, r := range targets {
			key, _ := scalar(r[remote])
			if key == nil {
				continue
			}
			if index[key] != nil {
				return nil, errInput
			}
			index[key] = r
		}
		out := rows[:0]
		for _, r := range rows {
			key, _ := scalar(r[local])
			target := index[key]
			if target == nil && !left {
				continue
			}
			for alias, k := range aliases {
				r[alias] = target[k]
			}
			out = append(out, r)
		}
		return out, nil
	})
}

type Groups struct {
	query QuerySet
	keys  []string
}

func (q QuerySet) GroupBy(fields ...string) Groups { return Groups{q, slices.Clone(fields)} }
func (m Measure) result(rows []Row) (any, error) {
	n := 0
	sum := 0.0
	var best any
	for _, r := range rows {
		v, _ := scalar(r[m.Field])
		if v == nil && m.Field != "" {
			continue
		}
		n++
		switch m.Op {
		case "min", "max":
			c, ok := compare(v, best)
			if !ok {
				return nil, errInput
			}
			if best == nil || m.Op == "min" && c < 0 || m.Op == "max" && c > 0 {
				best = v
			}
		case "sum", "avg":
			x, ok := v.(float64)
			if !ok {
				return nil, errInput
			}
			sum += x
			if _, ok := scalar(sum); !ok {
				return nil, errInput
			}
		}
	}
	if m.Op == "count" {
		return n, nil
	}
	if n == 0 {
		return nil, nil
	}
	if m.Op == "avg" {
		return sum / float64(n), nil
	}
	if m.Op == "sum" {
		return sum, nil
	}
	return best, nil
}
func (g Groups) Aggregate(measures map[string]Measure) QuerySet {
	q := g.query
	for _, key := range g.keys {
		if !slices.Contains(q.fields, key) {
			return QuerySet{}
		}
	}
	if len(measures) == 0 {
		return QuerySet{}
	}
	specs := maps.Clone(measures)
	for _, m := range specs {
		if m.Op == "count" && m.Field == "" {
			continue
		}
		if !slices.Contains(q.fields, m.Field) || !slices.Contains([]string{"count", "min", "max", "avg", "sum"}, m.Op) {
			return QuerySet{}
		}
	}
	return q.step(slices.Concat(g.keys, slices.Sorted(maps.Keys(specs))), func(rows []Row) ([]Row, error) {
		groups := map[string][]Row{}
		var order []string
		if len(g.keys) == 0 {
			order = append(order, "{}")
			groups["{}"] = nil
		}
		for _, r := range rows {
			key := rowKey(subset(r, g.keys))
			if _, exists := groups[key]; !exists {
				order = append(order, key)
			}
			groups[key] = append(groups[key], r)
		}
		out := make([]Row, 0, len(order))
		for _, key := range order {
			group := groups[key]
			row := Row{}
			if len(group) > 0 {
				row = subset(group[0], g.keys)
			}
			for alias, m := range specs {
				value, err := m.result(group)
				if err != nil {
					return nil, err
				}
				row[alias] = value
			}
			out = append(out, row)
		}
		return out, nil
	})
}
