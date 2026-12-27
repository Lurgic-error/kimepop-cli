package application

import (
	"fmt"
	"maps"
	"math/big"
	"slices"
	"strconv"
	"strings"
	"time"
)

type accumulator struct {
	count, n  int
	sum       big.Rat
	low, high *big.Rat
}

func (a *accumulator) add(v *big.Rat) {
	a.count++
	if v == nil {
		return
	}
	a.n++
	a.sum.Add(&a.sum, v)
	if a.low == nil || a.low.Cmp(v) > 0 {
		a.low = v
	}
	if a.high == nil || a.high.Cmp(v) < 0 {
		a.high = v
	}
}

type group struct {
	accumulator
	category, period string
	fields           Record
	distinct         map[string]int
	cells            map[string]*accumulator
}

func bucket(day, granularity string, start int) string {
	d, err := time.Parse(time.DateOnly, day)
	if err != nil {
		return ""
	}
	month := int(d.Month())
	year := d.Year()
	if month < start {
		year--
	}
	switch granularity {
	case "day":
		return day
	case "month":
		return day[:7]
	case "quarter":
		return fmt.Sprintf("%04d-Q%d", year, 1+(month-start+12)%12/3)
	default:
		return fmt.Sprintf("%04d", year)
	}
}

func (a Service) summary(tx Reader, req Request) ([]Record, error) {
	m := req.Module
	policy := m.QueryPolicy
	if policy == nil || !policy.Summary || !a.canRead(req, "list") || !a.canRead(req, "find") {
		return nil, forbidden
	}
	req.Route.Action = "list"
	plan, p, err := planSearch(req)
	if err != nil {
		return nil, err
	}
	invalid := bad("Invalid summary parameters")
	if plan.cursor != "" || plan.facet != "" || len(plan.fields) > 0 {
		return nil, invalid
	}
	for k := range p {
		if !slices.Contains([]string{"group", "measure", "date", "bucket", "yearStart", "distinct", "pivot"}, k) {
			return nil, invalid
		}
	}
	measure, date, period, distinct, pivot := p.Get("measure"), p.Get("date"), p.Get("bucket"), p.Get("distinct"), p.Get("pivot")
	var groups []string
	if p.Get("group") != "" {
		groups = strings.Split(p.Get("group"), ",")
	}
	if len(groups) > 4 {
		return nil, invalid
	}
	for _, k := range slices.Concat(groups, []string{measure, date, distinct, pivot}) {
		if k != "" && (!slices.Contains(policy.Fields, k) || m.Fields[k].Array || m.Fields[k].Structured()) {
			return nil, invalid
		}
	}
	f := m.Fields[measure]
	if measure != "" && !slices.Contains([]string{"number", "integer", "decimal", "percentage", "bigInteger"}, f.Type) {
		return nil, invalid
	}
	scale := f.Scale
	if f.Type == "number" {
		scale = 6
	}
	start := 1
	if v := p.Get("yearStart"); v != "" {
		start, err = strconv.Atoi(v)
		if err != nil || start < 1 || start > 12 {
			return nil, invalid
		}
	}
	if date != "" && (m.Fields[date].Type != "dateOnly" || !slices.Contains([]string{"day", "month", "quarter", "year"}, period)) || date == "" && period != "" {
		return nil, invalid
	}
	q := Query{Equal: map[string]string{"isArchived": "false"}}
	if err := plan.scope(q, req.Actor); err != nil {
		return nil, err
	}
	all := map[string]*group{}
	var failure error
	entries := 0
	err = tx.Visit(m.Key, q, func(r Record) bool {
		if !m.Authorize(req.Actor, "find", r) || !m.Authorize(req.Actor, "summary", r) || plan.score(r) < 0 {
			return true
		}
		fields := Record{}
		for _, k := range groups {
			fields[k] = r[k]
		}
		category := Tag(fields)
		label := ""
		if date != "" {
			label = bucket(text(r, date), period, start)
			if label == "" {
				return true
			}
		}
		key := category + "/" + label
		g := all[key]
		if g == nil {
			g = &group{category: category, period: label, fields: fields, distinct: map[string]int{}, cells: map[string]*accumulator{}}
			all[key] = g
			entries++
		}
		var n *big.Rat
		if measure != "" && r[measure] != nil {
			var ok bool
			n, ok = new(big.Rat).SetString(fmt.Sprint(r[measure]))
			if !ok {
				failure = bad("Invalid numeric value")
				return false
			}
		}
		g.add(n)
		if distinct != "" && r[distinct] != nil {
			v := fmt.Sprint(r[distinct])
			if g.distinct[v] == 0 {
				entries++
			}
			g.distinct[v]++
		}
		if pivot != "" && r[pivot] != nil {
			v := fmt.Sprint(r[pivot])
			if g.cells[v] == nil {
				g.cells[v] = &accumulator{}
				entries++
			}
			g.cells[v].add(n)
		}
		if entries > 4000 {
			failure = bad("Narrow the summary")
			return false
		}
		return true
	})
	if err != nil {
		return nil, err
	}
	if failure != nil {
		return nil, failure
	}
	minimum := max(1, policy.MinimumGroup)
	rows := []Record{}
	var prev *group
	var running big.Rat
	ordered := slices.Collect(maps.Values(all))
	slices.SortFunc(ordered, func(x, y *group) int {
		if c := strings.Compare(fmt.Sprint(x.fields), fmt.Sprint(y.fields)); c != 0 {
			return c
		}
		return strings.Compare(x.period, y.period)
	})
	for _, g := range ordered {
		if g.count < minimum || measure != "" && g.n < minimum {
			continue
		}
		row := Record{"group": g.fields, "count": g.count}
		// A hidden cell, including an absent pivot, must not influence
		// later running totals or period comparisons.
		if pivot != "" {
			cells := Record{}
			suppressed := false
			missing, missingMeasured := g.count, g.n
			for k, c := range g.cells {
				missing -= c.count
				missingMeasured -= c.n
				if c.count < minimum || measure != "" && c.n < minimum {
					suppressed = true
					continue
				}
				if measure == "" {
					cells[k] = c.count
				} else {
					cells[k] = c.sum.FloatString(scale)
				}
			}
			if suppressed || missing > 0 && (missing < minimum || measure != "" && missingMeasured < minimum) {
				continue
			}
			row["pivot"] = cells
		}
		if date != "" {
			row["period"] = g.period
		}
		if measure != "" {
			row["sum"] = g.sum.FloatString(scale)
			row["average"] = new(big.Rat).Quo(&g.sum, big.NewRat(int64(g.n), 1)).FloatString(max(2, scale))
			row["min"] = g.low.FloatString(scale)
			row["max"] = g.high.FloatString(scale)
			if date != "" {
				if prev == nil || prev.category != g.category {
					running.SetInt64(0)
				} else {
					change := new(big.Rat).Sub(&g.sum, &prev.sum)
					row["change"] = change.FloatString(scale)
					if prev.sum.Sign() != 0 {
						row["percentChange"] = new(big.Rat).Quo(change.Mul(change, big.NewRat(100, 1)), new(big.Rat).Abs(&prev.sum)).FloatString(2)
					}
				}
				row["running"] = running.Add(&running, &g.sum).FloatString(scale)
				prev = g
			}
		}
		if distinct != "" {
			names := []string{}
			for k, count := range g.distinct {
				if count >= minimum {
					names = append(names, k)
				}
			}
			slices.Sort(names)
			row["distinct"] = names
			row["distinctCount"] = len(names)
		}
		rows = append(rows, row)
	}
	return rows, nil
}
