package analytics

import (
	"bytes"
	"context"
	"encoding/csv"
	"fmt"
	"io"
	"maps"
	"math/big"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/documents"
)

type Column struct{ Name, Label, Permission string }
type Report struct {
	Tenant, Name, Title, Owner, Department string
	Version                                int
	Fields                                 []Column
	ID, Measure, Group, Period             string
}
type Parameters struct {
	Filter map[string]string
	Select []string
}
type Summary struct {
	Count                 int
	Sum, Minimum, Maximum string
}
type Point struct{ Period, Value, Change string }
type Result struct {
	Rows   []Row
	Total  Summary
	Groups map[string]Summary
	Pivot  map[string]map[string]Summary
	Series []Point
}

func value(n *big.Rat) string { digits, _ := n.FloatPrec(); return n.FloatString(digits) }
func exact(s string) (*big.Rat, error) {
	if len(s) > 128 || !numeric.MatchString(s) {
		return nil, errInput
	}
	n, ok := new(big.Rat).SetString(s)
	if !ok {
		return nil, errInput
	}
	return n, nil
}
func add(s Summary, n *big.Rat) Summary {
	if s.Count == 0 {
		return Summary{1, value(n), value(n), value(n)}
	}
	sum, _ := new(big.Rat).SetString(s.Sum)
	low, _ := new(big.Rat).SetString(s.Minimum)
	high, _ := new(big.Rat).SetString(s.Maximum)
	if low.Cmp(n) > 0 {
		s.Minimum = value(n)
	}
	if high.Cmp(n) < 0 {
		s.Maximum = value(n)
	}
	s.Count++
	s.Sum = value(sum.Add(sum, n))
	return s
}

type projection struct {
	columns []Column
	ids     map[string]bool
}

func (r Report) project(p Access, q Parameters, export bool) (projection, error) {
	var result projection
	if !ident.MatchString(r.Name) || r.Version < 1 || !p.allows(r.Tenant, r.Name+":view") || export && !p.allows(r.Tenant, r.Name+":export") || r.Department != "" && p.Department != r.Department || r.Owner != "" && p.User != r.Owner {
		return result, errInput
	}
	visible := map[string]bool{}
	for _, c := range r.Fields {
		if _, exist := visible[c.Name]; exist || !ident.MatchString(c.Name) {
			return result, errInput
		}
		visible[c.Name] = c.Permission == "" || p.allows(r.Tenant, c.Permission)
		if visible[c.Name] {
			result.columns = append(result.columns, c)
		}
	}
	if !visible[r.ID] || !visible[r.Measure] || r.Group != "" && !visible[r.Group] || r.Period != "" && !visible[r.Period] {
		return result, errInput
	}
	for key := range q.Filter {
		if !visible[key] {
			return result, errInput
		}
	}
	if q.Select != nil {
		result.ids = map[string]bool{}
		for _, id := range q.Select {
			result.ids[id] = true
		}
	}
	return result, nil
}
func text(row Row, key string) string {
	if row[key] == nil {
		return ""
	}
	return fmt.Sprint(row[key])
}
func (r Report) row(column projection, source Row, q Parameters) (Row, bool, error) {
	if column.ids != nil && !column.ids[text(source, r.ID)] {
		return nil, false, nil
	}
	for key, want := range q.Filter {
		if text(source, key) != want {
			return nil, false, nil
		}
	}
	row := Row{}
	for _, c := range column.columns {
		v := source[c.Name]
		switch v.(type) {
		case nil, string, bool, int, int64:
			row[c.Name] = v
		default:
			return nil, false, errInput
		}
	}
	return row, true, nil
}
func (r Report) Analyze(p Access, source []Row, q Parameters) (Result, error) {
	cols, err := r.project(p, q, false)
	if err != nil {
		return Result{}, err
	}
	out := Result{Groups: map[string]Summary{}, Pivot: map[string]map[string]Summary{}}
	periods := map[string]Summary{}
	for _, src := range source {
		row, ok, err := r.row(cols, src, q)
		if err != nil {
			return Result{}, err
		}
		if !ok {
			continue
		}
		n, err := exact(text(row, r.Measure))
		if err != nil {
			return Result{}, err
		}
		group, period := text(row, r.Group), text(row, r.Period)
		out.Rows = append(out.Rows, row)
		out.Total = add(out.Total, n)
		out.Groups[group] = add(out.Groups[group], n)
		if out.Pivot[group] == nil {
			out.Pivot[group] = map[string]Summary{}
		}
		out.Pivot[group][period] = add(out.Pivot[group][period], n)
		periods[period] = add(periods[period], n)
	}
	var prev *big.Rat
	for _, period := range slices.Sorted(maps.Keys(periods)) {
		point := Point{Period: period, Value: periods[period].Sum}
		current, _ := new(big.Rat).SetString(point.Value)
		if prev != nil {
			point.Change = value(new(big.Rat).Sub(current, prev))
		}
		out.Series = append(out.Series, point)
		prev = current
	}
	return out, nil
}
func (r Report) Preview(p Access, source []Row, q Parameters, limit int) (Result, error) {
	if limit < 1 || limit > 100 {
		return Result{}, errInput
	}
	result, err := r.Analyze(p, source, q)
	result.Rows = slices.Clip(result.Rows[:min(len(result.Rows), limit)])
	return result, err
}
func rowValues(cols []Column, row Row) []string {
	values := make([]string, len(cols))
	for i, c := range cols {
		values[i] = c.Label
		if row != nil {
			values[i] = text(row, c.Name)
		}
	}
	return values
}
func (r Report) Export(p Access, source []Row, q Parameters, format string) ([]byte, error) {
	if format == "csv" {
		var out bytes.Buffer
		err := r.Stream(context.Background(), p, q, func(yield func(Row) error) error {
			for _, row := range source {
				if err := yield(row); err != nil {
					return err
				}
			}
			return nil
		}, &out, nil)
		if err != nil {
			return nil, err
		}
		return out.Bytes(), nil
	}
	cols, err := r.project(p, q, true)
	if err != nil {
		return nil, err
	}
	tpl := documents.Template{Name: r.Name, Title: r.Title, Kind: "letter", Version: r.Version, Columns: rowValues(cols.columns, nil)}
	input := documents.Input{Number: fmt.Sprintf("v%d", r.Version)}
	for _, src := range source {
		row, ok, err := r.row(cols, src, q)
		if err != nil {
			return nil, err
		}
		if ok {
			input.Rows = append(input.Rows, rowValues(cols.columns, row))
		}
	}
	return tpl.Render(documents.Operator{Tenant: p.Tenant, ID: p.User, Grants: []string{"generate"}}, p.Tenant, format, input)
}

type Source func(func(Row) error) error

func (r Report) Stream(ctx context.Context, p Access, q Parameters, src Source, out io.Writer, progress func(int)) error {
	cols, err := r.project(p, q, true)
	if err != nil {
		return err
	}
	w := csv.NewWriter(out)
	write := func(row []string) error {
		for i, v := range row {
			trimmed := strings.TrimSpace(v)
			if trimmed != "" && strings.ContainsAny(trimmed[:1], "=+-@") || strings.HasPrefix(v, "\t") || strings.HasPrefix(v, "\r") {
				row[i] = "'" + v
			}
		}
		return w.Write(row)
	}
	if err = write(rowValues(cols.columns, nil)); err != nil {
		return err
	}
	total := 0
	err = src(func(raw Row) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		row, ok, err := r.row(cols, raw, q)
		if err != nil || !ok {
			return err
		}
		if err = write(rowValues(cols.columns, row)); err != nil {
			return err
		}
		total++
		if progress != nil {
			progress(total)
		}
		return nil
	})
	if err != nil {
		return err
	}
	w.Flush()
	return w.Error()
}
