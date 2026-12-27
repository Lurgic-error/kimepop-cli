package analytics

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
)

// ReportScope comes from verified request context. The service owns each
// kp_report_* view and the column allowlist. Never derive them from a request.
type ReportScope struct{ Tenant, Subject, Purpose, Revision string }

// ReportQuery is an immutable, lazy read plan. Slice terminates the plan so
// child operations cannot accidentally change the meaning of a selected page.
type ReportQuery struct {
	model         *reportBinding
	scope         ReportScope
	fields        []string
	text          string
	args          []any
	steps         int
	order         []string
	offset, limit int
	sliced        bool
}

func allowedNames(keys []string) bool {
	if !validColumns(keys) || len(keys) > 64 {
		return false
	}
	seen := map[string]bool{}
	for _, key := range keys {
		folded := strings.ToLower(key)
		if len(key) > 63 || strings.HasPrefix(folded, "kp_") || seen[folded] {
			return false
		}
		seen[folded] = true
	}
	return true
}
func sqlField(alias, field string) string { return alias + ".\"" + field + "\"" }
func projectionList(alias string, fields []string) string {
	names := make([]string, len(fields))
	for i, k := range fields {
		names[i] = sqlField(alias, k)
	}
	return strings.Join(names, ",")
}
func SQLReport(view string, scope ReportScope, fields ...string) ReportQuery {
	if !strings.HasPrefix(view, "kp_report_") || len(view) > 63 || len(view) <= len("kp_report_") || !ident.MatchString(view) || !allowedNames(fields) {
		return ReportQuery{}
	}
	args := []any{scope.Tenant, scope.Subject, scope.Purpose, scope.Revision}
	for _, s := range args {
		v := s.(string)
		if strings.TrimSpace(v) == "" || len(v) > 256 {
			return ReportQuery{}
		}
	}
	return ReportQuery{scope: scope, fields: slices.Clone(fields), args: args, steps: 1, limit: 10000,
		text: "SELECT " + projectionList("b", fields) + " FROM \"" + view + "\" b WHERE b.kp_tenant=? AND b.kp_subject=? AND b.kp_purpose=? AND b.kp_revision=?"}
}
func (q ReportQuery) has(field string) bool { return slices.Contains(q.fields, field) }
func (q ReportQuery) ready() bool           { return q.text != "" && !q.sliced && q.steps < 16 }
func (q ReportQuery) wrap(fields []string, expr, tail string) ReportQuery {
	if !q.ready() || !allowedNames(fields) || len(q.args) > 800 {
		return ReportQuery{}
	}
	for _, field := range q.order {
		if !slices.Contains(fields, strings.TrimPrefix(field, "-")) {
			return ReportQuery{}
		}
	}
	q.text = "SELECT " + expr + " FROM (" + q.text + ") b" + tail
	q.fields = slices.Clone(fields)
	q.model = nil
	q.steps++
	return q
}

func (p Predicate) sqlTerm(args *[]any) (string, error) {
	if p.terms != nil {
		terms := make([]string, 0, len(p.terms))
		for _, t := range p.terms {
			sql, err := t.sqlTerm(args)
			if err != nil {
				return "", err
			}
			terms = append(terms, sql)
		}
		switch p.op {
		case "not":
			return "(NOT " + terms[0] + ")", nil
		case "any":
			return "(" + strings.Join(terms, " OR ") + ")", nil
		case "all":
			return "(" + strings.Join(terms, " AND ") + ")", nil
		}
	}
	col := sqlField("b", p.field)
	switch p.op {
	case "isnull":
		if p.value == true {
			return col + " IS NULL", nil
		}
		return col + " IS NOT NULL", nil
	case "in":
		parts := []string{}
		slots := []string{}
		for value := range p.members {
			if value == nil {
				parts = append(parts, col+" IS NULL")
				continue
			}
			slots = append(slots, "?")
			*args = append(*args, value)
		}
		if len(slots) > 0 {
			parts = append(parts, "COALESCE("+col+" IN ("+strings.Join(slots, ",")+"),FALSE)")
		}
		if len(parts) == 0 {
			return "FALSE", nil
		}
		return "(" + strings.Join(parts, " OR ") + ")", nil
	case "exact":
		if p.value == nil {
			return col + " IS NULL", nil
		}
	case "icontains":
		s := strings.NewReplacer("~", "~~", "%", "~%", "_", "~_").Replace(p.value.(string))
		*args = append(*args, "%"+s+"%")
		return "COALESCE(LOWER(" + col + ") LIKE LOWER(?) ESCAPE '~',FALSE)", nil
	}
	op := map[string]string{"gt": ">", "gte": ">=", "lt": "<", "lte": "<=", "exact": "="}[p.op]
	if op == "" {
		return "", errInput
	}
	*args = append(*args, p.value)
	return "COALESCE(" + col + op + "?,FALSE)", nil
}
func (q ReportQuery) Filter(p Predicate) ReportQuery {
	budget := 128
	if !q.ready() || !p.valid(QuerySet{fields: q.fields}, 0, &budget) {
		return ReportQuery{}
	}
	args := slices.Clone(q.args)
	where, err := p.sqlTerm(&args)
	if err != nil {
		return ReportQuery{}
	}
	q.args = args
	next := q.wrap(q.fields, projectionList("b", q.fields), " WHERE "+where)
	next.model = q.model
	return next
}
func (q ReportQuery) Exclude(p Predicate) ReportQuery { return q.Filter(Not(p)) }
func (q ReportQuery) Having(p Predicate) ReportQuery  { return q.Filter(p) }
func (q ReportQuery) Values(keys ...string) ReportQuery {
	if !allowedNames(keys) {
		return ReportQuery{}
	}
	for _, k := range keys {
		if !q.has(k) {
			return ReportQuery{}
		}
	}
	next := q.wrap(keys, projectionList("b", keys), "")
	next.model = q.model
	return next
}
func (q ReportQuery) Distinct() ReportQuery {
	return q.wrap(q.fields, "DISTINCT "+projectionList("b", q.fields), "")
}
func (q ReportQuery) Annotate(alias, left, op, right string) ReportQuery {
	if !q.has(left) || !q.has(right) || !slices.Contains([]string{"+", "-", "*", "/"}, op) {
		return ReportQuery{}
	}
	a, b := sqlField("b", left), sqlField("b", right)
	if op == "/" {
		a = "CAST(" + a + " AS DOUBLE PRECISION)"
		b = "NULLIF(" + b + ",0)"
	}
	return q.wrap(slices.Concat(q.fields, []string{alias}), projectionList("b", q.fields)+",("+a+op+b+") AS \""+alias+"\"", "")
}
func (q ReportQuery) measure(alias string, m Measure) string {
	if m.Op == "count" && m.Field == "" {
		return "COUNT(*)"
	}
	if !q.has(m.Field) || !slices.Contains([]string{"count", "sum", "min", "max", "avg"}, m.Op) {
		return ""
	}
	expr := strings.ToUpper(m.Op) + "(" + sqlField(alias, m.Field) + ")"
	if m.Op == "avg" || m.Op == "sum" {
		return "CAST(" + expr + " AS DOUBLE PRECISION)"
	}
	return expr
}

// Correlate computes one aggregate or EXISTS per source row. Both sides
// retain independent filters and must share the same authenticated scope.
func (q ReportQuery) Correlate(alias, local string, other ReportQuery, remote string, m Measure) ReportQuery {
	if !q.ready() || !other.ready() || q.scope != other.scope || !q.has(local) || !other.has(remote) || q.steps+other.steps >= 16 {
		return ReportQuery{}
	}
	fn := other.measure("d", m)
	prefix := ""
	if m.Op == "exists" && m.Field == "" {
		prefix = "EXISTS "
		fn = "1"
	}
	if fn == "" {
		return ReportQuery{}
	}
	expr := prefix + "(SELECT " + fn + " FROM (" + other.text + ") d WHERE " + sqlField("d", remote) + "=" + sqlField("b", local) + ") AS \"" + alias + "\""
	q.args = slices.Concat(other.args, q.args)
	q.steps += other.steps
	return q.wrap(slices.Concat(q.fields, []string{alias}), projectionList("b", q.fields)+","+expr, "")
}

type ReportGroups struct {
	query ReportQuery
	keys  []string
}

func (q ReportQuery) GroupBy(keys ...string) ReportGroups { return ReportGroups{q, slices.Clone(keys)} }
func (q ReportQuery) Aggregate(spec map[string]Measure) ReportQuery {
	return q.GroupBy().Aggregate(spec)
}
func (g ReportGroups) Aggregate(spec map[string]Measure) ReportQuery {
	q := g.query
	if len(spec) == 0 || len(spec) > 64 {
		return ReportQuery{}
	}
	fields := slices.Clone(g.keys)
	expr := []string{}
	tail := ""
	if len(fields) > 0 {
		if !allowedNames(fields) {
			return ReportQuery{}
		}
		for _, k := range fields {
			if !q.has(k) {
				return ReportQuery{}
			}
		}
		cols := projectionList("b", fields)
		expr = append(expr, cols)
		tail = " GROUP BY " + cols
	}
	for _, alias := range slices.Sorted(maps.Keys(spec)) {
		m := q.measure("b", spec[alias])
		if m == "" {
			return ReportQuery{}
		}
		fields = append(fields, alias)
		expr = append(expr, m+" AS \""+alias+"\"")
	}
	return q.wrap(fields, strings.Join(expr, ","), tail)
}
func (q ReportQuery) OrderBy(order ...string) ReportQuery {
	if !q.ready() || len(order) == 0 || len(order) > 64 {
		return ReportQuery{}
	}
	seen := map[string]bool{}
	for _, term := range order {
		k := strings.TrimPrefix(term, "-")
		if !q.has(k) || seen[k] {
			return ReportQuery{}
		}
		seen[k] = true
	}
	q.order = slices.Clone(order)
	return q
}
func (q ReportQuery) Slice(start, end int) ReportQuery {
	if !q.ready() || len(q.order) == 0 || start < 0 || start > end || end-start > 10000 || end > 10000000 {
		return ReportQuery{}
	}
	q.offset = start
	q.limit = end - start
	q.sliced = true
	return q
}
func (q ReportQuery) page(text string, reverse bool) string {
	if len(q.order) > 0 {
		order := make([]string, len(q.order))
		for i, term := range q.order {
			k := strings.TrimPrefix(term, "-")
			order[i] = "\"" + k + "\""
			if (k != term) != reverse {
				order[i] += " DESC"
			}
			if reverse {
				order[i] += " NULLS FIRST"
			} else {
				order[i] += " NULLS LAST"
			}
		}
		text += " ORDER BY " + strings.Join(order, ",")
	}
	return text + fmt.Sprintf(" LIMIT %d OFFSET %d", q.limit, q.offset)
}

// An explicit slice changes the logical result. The implicit row delivery
// limit applies only when returning rows, never to a count or existence test.
func (q ReportQuery) source() string {
	if q.sliced {
		return q.page(q.text, false)
	}
	return q.text
}

func (q ReportQuery) SQL() (string, []any, error) {
	return q.bind(q.page(q.text, false))
}
func (q ReportQuery) bind(text string) (string, []any, error) {
	if q.text == "" || len(q.args) > 800 {
		return "", nil, errInput
	}
	var out strings.Builder
	ix := 0
	for _, ch := range text {
		if ch == '?' {
			ix++
			out.WriteByte('$')
			out.WriteString(strconv.Itoa(ix))
		} else {
			out.WriteRune(ch)
		}
	}
	if ix != len(q.args) {
		return "", nil, errInput
	}
	return out.String(), slices.Clone(q.args), nil
}

// ReportReader accepts a service-owned database or its transaction.
type ReportReader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func (q ReportQuery) List(ctx context.Context, db ReportReader) ([]Row, error) {
	return q.read(ctx, db, q.page(q.text, false), q.fields)
}

func (q ReportQuery) read(ctx context.Context, db ReportReader, text string, fields []string) ([]Row, error) {
	stmt, args, err := q.bind(text)
	if err != nil || db == nil {
		return nil, errInput
	}
	rows, err := db.QueryContext(ctx, stmt, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Row{}
	values := make([]any, len(fields))
	dest := make([]any, len(values))
	for i := range dest {
		dest[i] = &values[i]
	}
	for rows.Next() {
		if err := rows.Scan(dest...); err != nil {
			return nil, err
		}
		row := Row{}
		for i, k := range fields {
			if _, ok := scalar(values[i]); !ok {
				return nil, errInput
			}
			row[k] = values[i]
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

func (q ReportQuery) total(ctx context.Context, db ReportReader, text string) (int64, error) {
	rows, err := q.read(ctx, db, text, []string{"total"})
	if err != nil {
		return 0, err
	}
	if len(rows) != 1 {
		return 0, errInput
	}
	n, ok := rows[0]["total"].(int64)
	if !ok || n < 0 {
		return 0, errInput
	}
	return n, nil
}

// Count returns the number of matches in the database, respecting explicit slices.
func (q ReportQuery) Count(ctx context.Context, db ReportReader) (int64, error) {
	return q.total(ctx, db, "SELECT COUNT(*) AS total FROM ("+q.source()+") b")
}

func (q ReportQuery) Exists(ctx context.Context, db ReportReader) (bool, error) {
	n, err := q.total(ctx, db, "SELECT CASE WHEN EXISTS ("+q.source()+") THEN 1 ELSE 0 END AS total")
	return n > 0, err
}

var ErrMultipleRows = errors.New("report matched more than one row")

// Get accepts one optional filter and distinguishes sql.ErrNoRows from ErrMultipleRows.
func (q ReportQuery) Get(ctx context.Context, db ReportReader, filter ...Predicate) (Row, error) {
	if len(filter) > 1 {
		return nil, errInput
	}
	if len(filter) == 1 {
		q = q.Filter(filter[0])
	}
	q.limit = min(q.limit, 2)
	rows, err := q.List(ctx, db)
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

func (q ReportQuery) edge(ctx context.Context, db ReportReader, reverse bool) (Row, error) {
	if len(q.order) == 0 {
		return nil, errInput
	}
	text := q.text
	if reverse && q.sliced {
		// Reverse the selected page, not the whole source.
		text = "SELECT " + projectionList("b", q.fields) + " FROM (" + q.source() + ") b"
		q.offset = 0
	}
	q.limit = min(q.limit, 1)
	rows, err := q.read(ctx, db, q.page(text, reverse), q.fields)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return rows[0], nil
}

// First and Last require explicit ordering and return nil for an empty result.
func (q ReportQuery) First(ctx context.Context, db ReportReader) (Row, error) {
	return q.edge(ctx, db, false)
}

func (q ReportQuery) Last(ctx context.Context, db ReportReader) (Row, error) {
	return q.edge(ctx, db, true)
}

// ValuesList returns one projected scalar per result, including nil values.
func (q ReportQuery) ValuesList(ctx context.Context, db ReportReader, field string) ([]any, error) {
	if !q.has(field) {
		return nil, errInput
	}
	text := "SELECT " + sqlField("b", field) + " FROM (" + q.text + ") b"
	rows, err := q.read(ctx, db, q.page(text, false), []string{field})
	if err != nil {
		return nil, err
	}
	values := make([]any, len(rows))
	for i, r := range rows {
		values[i] = r[field]
	}
	return values, nil
}

// Prefetch attaches ordered child projections in at most two statements.
// Supply a transaction with a consistent snapshot when both reads must agree.
func (q ReportQuery) Prefetch(ctx context.Context, db ReportReader, alias, local string, child ReportQuery, remote string, fields ...string) ([]Row, error) {
	if !q.has(local) || !child.has(remote) || !child.ready() || len(child.order) == 0 ||
		q.scope != child.scope || q.steps+child.steps >= 16 || len(q.args)+len(child.args) > 800 ||
		!allowedNames(fields) || !allowedNames(slices.Concat(q.fields, []string{alias})) ||
		len(q.fields)+1+len(fields) > 64 {
		return nil, errInput
	}
	// Freeze the requested projection before invoking either database read.
	fields = slices.Clone(fields)
	for _, field := range fields {
		if !child.has(field) {
			return nil, errInput
		}
	}
	// Reject a truncated collection instead of reporting incomplete relations.
	const maxRows = 10000
	if !q.sliced {
		q.limit = maxRows + 1
	}
	parents, err := q.List(ctx, db)
	if err != nil {
		return nil, err
	}
	if len(parents) > maxRows {
		return nil, errInput
	}
	positions := make(map[any][]int)
	keys := []any{}
	for i, row := range parents {
		row[alias] = []Row{}
		key, _ := scalar(row[local])
		if key == nil {
			continue
		}
		if _, seen := positions[key]; !seen {
			if len(q.args)+len(child.args)+len(keys) >= 800 {
				return nil, errInput
			}
			keys = append(keys, row[local])
		}
		positions[key] = append(positions[key], i)
	}
	if len(keys) == 0 {
		return parents, nil
	}
	selected := fields
	if !slices.Contains(selected, remote) {
		selected = slices.Concat(fields, []string{remote})
	}
	remaining := maxRows - len(parents)
	child.limit = remaining + 1
	child.args = slices.Concat(child.args, keys)
	text := "SELECT " + projectionList("b", selected) + " FROM (" + child.text + ") b WHERE " +
		sqlField("b", remote) + " IN (?" + strings.Repeat(",?", len(keys)-1) + ")"
	rows, err := child.read(ctx, db, child.page(text, false), selected)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		key, _ := scalar(row[remote])
		indexes := positions[key]
		// Never silently coerce incompatible key types or discard matches.
		if len(indexes) == 0 || len(indexes) > remaining {
			return nil, errInput
		}
		remaining -= len(indexes)
		for _, i := range indexes {
			parents[i][alias] = append(parents[i][alias].([]Row), subset(row, fields))
		}
	}
	return parents, nil
}

// Every SQL branch has its own mandatory grant predicates. Restrict the
// complete plan, including reused branches, before combining query text.
func (q ReportQuery) combine(other ReportQuery, fields []string, expr, tail string) ReportQuery {
	if !other.ready() || !q.ready() || q.scope != other.scope || q.steps+other.steps >= 16 {
		return ReportQuery{}
	}
	q.args = slices.Concat(q.args, other.args)
	q.steps += other.steps
	return q.wrap(fields, expr, tail)
}

// Join retains all matching pairs, including one-to-many links.
func (q ReportQuery) Join(other ReportQuery, local, remote string, aliases map[string]string, left bool) ReportQuery {
	if !q.has(local) || !other.has(remote) || len(aliases) == 0 || len(aliases) > 64 {
		return ReportQuery{}
	}
	names := slices.Sorted(maps.Keys(aliases))
	fields := slices.Concat(q.fields, names)
	if !allowedNames(fields) {
		return ReportQuery{}
	}
	expr := projectionList("b", q.fields)
	for _, name := range names {
		if !other.has(aliases[name]) {
			return ReportQuery{}
		}
		expr += "," + sqlField("d", aliases[name]) + " AS \"" + name + "\""
	}
	kind := " JOIN "
	if left {
		kind = " LEFT JOIN "
	}
	tail := kind + "(" + other.text + ") d ON " + sqlField("b", local) + "=" + sqlField("d", remote)
	return q.combine(other, fields, expr, tail)
}

func (q ReportQuery) InQuery(local string, other ReportQuery, remote string) ReportQuery {
	if !q.has(local) || !other.has(remote) {
		return ReportQuery{}
	}
	tail := " WHERE " + sqlField("b", local) + " IN (SELECT " + sqlField("d", remote) + " FROM (" + other.text + ") d)"
	return q.combine(other, q.fields, projectionList("b", q.fields), tail)
}
func (q ReportQuery) set(other ReportQuery, op string) ReportQuery {
	if !slices.Equal(q.fields, other.fields) {
		return ReportQuery{}
	}
	tail := " " + op + " SELECT " + projectionList("d", q.fields) + " FROM (" + other.text + ") d"
	return q.combine(other, q.fields, projectionList("b", q.fields), tail)
}
func (q ReportQuery) Union(other ReportQuery) ReportQuery        { return q.set(other, "UNION") }
func (q ReportQuery) Intersection(other ReportQuery) ReportQuery { return q.set(other, "INTERSECT") }
func (q ReportQuery) Difference(other ReportQuery) ReportQuery   { return q.set(other, "EXCEPT") }

// Window order applies within a partition. OrderBy controls result order.
func (q ReportQuery) Window(alias, op string, partition, order []string, field string) ReportQuery {
	if q.OrderBy(order...).text == "" || len(partition) > 0 && !allowedNames(partition) {
		return ReportQuery{}
	}
	for _, key := range partition {
		if !q.has(key) {
			return ReportQuery{}
		}
	}
	over := ""
	if len(partition) > 0 {
		over = "PARTITION BY " + projectionList("b", partition) + " "
	}
	terms := make([]string, len(order))
	for i, term := range order {
		k := strings.TrimPrefix(term, "-")
		terms[i] = sqlField("b", k)
		if k != term {
			terms[i] += " DESC"
		}
		terms[i] += " NULLS LAST"
	}
	over += "ORDER BY " + strings.Join(terms, ",")
	var value string
	switch op {
	case "rank", "row_number", "dense_rank":
		if field != "" {
			return ReportQuery{}
		}
		value = strings.ToUpper(op) + "() OVER (" + over + ")"
	case "running_sum":
		if !q.has(field) {
			return ReportQuery{}
		}
		value = "CAST(SUM(" + sqlField("b", field) + ") OVER (" + over + " ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS DOUBLE PRECISION)"
	default:
		return ReportQuery{}
	}
	return q.wrap(slices.Concat(q.fields, []string{alias}), projectionList("b", q.fields)+","+value+" AS \""+alias+"\"", "")
}
