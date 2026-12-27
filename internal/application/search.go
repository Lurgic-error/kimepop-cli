package application

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"math/big"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type predicate func(Record) bool
type clause struct {
	All, Any         []clause
	Not              *clause
	Field, Op, Value string
}
type searchPlan struct {
	filters                   []predicate
	fields, terms             []string
	fuzzy                     bool
	facet, cursor, definition string
	policy                    *schema.QueryPolicy
	budget                    int
}

func (s *searchPlan) test(m Module, c clause, depth int) (predicate, error) {
	s.budget--
	invalid := bad("Invalid filter")
	if depth > 6 || s.budget < 0 {
		return nil, bad("Filter complexity limit exceeded")
	}
	forms := 0
	for _, set := range []bool{c.All != nil, c.Any != nil, c.Not != nil, c.Field != ""} {
		if set {
			forms++
		}
	}
	if forms != 1 {
		return nil, invalid
	}
	if c.Not != nil {
		p, err := s.test(m, *c.Not, depth+1)
		if err != nil {
			return nil, err
		}
		return func(r Record) bool { return !p(r) }, nil
	}
	if c.All != nil || c.Any != nil {
		list := append(c.All, c.Any...)
		all := c.All != nil
		if len(list) == 0 {
			return nil, invalid
		}
		group := make([]predicate, 0, len(list))
		for _, part := range list {
			p, err := s.test(m, part, depth+1)
			if err != nil {
				return nil, err
			}
			group = append(group, p)
		}
		return func(r Record) bool {
			for _, p := range group {
				if p(r) != all {
					return !all
				}
			}
			return all
		}, nil
	}
	key, v := c.Field, c.Value
	if !slices.Contains(s.policy.Fields, key) || len(v) > 2048 {
		return nil, invalid
	}
	f := m.Fields[key]
	switch c.Op {
	case "null":
		if v != "true" && v != "false" {
			return nil, invalid
		}
		return func(r Record) bool { return (r[key] == nil) == (v == "true") }, nil
	case "has":
		if !f.Array {
			return nil, invalid
		}
		return func(r Record) bool {
			items, _ := r[key].([]any)
			for _, item := range items {
				if fmt.Sprint(item) == v {
					return true
				}
			}
			return false
		}, nil
	case "box":
		if f.Type != "coordinates" || f.Array {
			return nil, invalid
		}
		parts := strings.Split(v, ",")
		if len(parts) != 4 {
			return nil, invalid
		}
		var b [4]float64
		for i, p := range parts {
			n, err := strconv.ParseFloat(p, 64)
			if err != nil || !(n >= -180 && n <= 180) || i%2 == 0 && (n < -90 || n > 90) {
				return nil, invalid
			}
			b[i] = n
		}
		if b[0] > b[2] || b[1] > b[3] {
			return nil, invalid
		}
		return func(r Record) bool {
			pt, _ := r[key].(Record)
			lat, x := pt["latitude"].(float64)
			lon, y := pt["longitude"].(float64)
			return x && y && lat >= b[0] && lat <= b[2] && lon >= b[1] && lon <= b[3]
		}, nil
	}
	if f.Array || f.Structured() {
		return nil, invalid
	}
	switch c.Op {
	case "eq", "in", "notIn":
		parts := []string{v}
		if c.Op != "eq" {
			parts = strings.Split(v, ",")
		}
		if len(parts) > 64 {
			return nil, invalid
		}
		return func(r Record) bool {
			return r[key] != nil && slices.Contains(parts, fmt.Sprint(r[key])) == (c.Op != "notIn")
		}, nil
	case "contains", "endsWith":
		return func(r Record) bool {
			str, ok := r[key].(string)
			return ok && (c.Op == "contains" && strings.Contains(str, v) || c.Op == "endsWith" && strings.HasSuffix(str, v))
		}, nil
	case "lt", "lte", "gt", "gte":
		date := f.Type == "dateOnly" || f.Type == "timeOnly"
		var target *big.Rat
		if date {
			if f.Validate(v) != nil {
				return nil, invalid
			}
		} else {
			if !slices.Contains([]string{"integer", "number", "bigInteger", "decimal", "percentage"}, f.Type) || !numericLiteral(v) {
				return nil, invalid
			}
			var ok bool
			target, ok = new(big.Rat).SetString(v)
			if !ok {
				return nil, invalid
			}
		}
		return func(r Record) bool {
			if r[key] == nil {
				return false
			}
			a := fmt.Sprint(r[key])
			cmp := strings.Compare(a, v)
			if !date {
				n, ok := new(big.Rat).SetString(a)
				if !ok {
					return false
				}
				cmp = n.Cmp(target)
			}
			return cmp == 0 && strings.HasSuffix(c.Op, "e") || cmp < 0 && c.Op[0] == 'l' || cmp > 0 && c.Op[0] == 'g'
		}, nil
	}
	return nil, invalid
}
func numericLiteral(v string) bool { return len(v) <= 128 && strings.Trim(v, "-0123456789.") == "" }
func wordsOf(s string) []string {
	return strings.FieldsFunc(strings.ToLower(s), func(c rune) bool { return !unicode.IsLetter(c) && !unicode.IsDigit(c) })
}

// At most one Unicode insertion, deletion or substitution.
func similar(a, b string) bool {
	if a == b {
		return true
	}
	if len(a) > 512 || len(b) > 512 {
		return false
	}
	x, y := []rune(a), []rune(b)
	if len(x) > len(y) {
		x, y = y, x
	}
	if len(y)-len(x) > 1 {
		return false
	}
	for i := range x {
		if x[i] != y[i] {
			if len(x) == len(y) {
				return slices.Equal(x[i+1:], y[i+1:])
			}
			return slices.Equal(x[i:], y[i+1:])
		}
	}
	return true
}
func (s searchPlan) score(row Record) int {
	for _, p := range s.filters {
		if !p(row) {
			return -1
		}
	}
	if len(s.terms) == 0 {
		return 0
	}
	var words []string
	for _, key := range s.policy.Text {
		words = append(words, wordsOf(text(row, key))...)
	}
	score := 0
	for _, term := range s.terms {
		hits := 0
		for _, word := range words {
			if word == term {
				hits += 2
			} else if s.fuzzy && similar(word, term) {
				hits++
			}
		}
		if hits == 0 {
			return -1
		}
		score += hits
	}
	return score
}

func planSearch(req Request) (*searchPlan, Parameters, error) {
	policy := req.Module.QueryPolicy
	if policy == nil || req.Route.Action != "list" {
		return nil, req.Query, nil
	}
	params := maps.Clone(req.Query)
	s := &searchPlan{policy: policy, budget: 40}
	invalid := bad("Invalid search parameters")
	if saved := params["saved"]; saved != nil {
		raw, ok := policy.Saved[params.Get("saved")]
		if !ok || len(saved) != 1 {
			return nil, nil, invalid
		}
		values, err := url.ParseQuery(raw)
		if err != nil {
			return nil, nil, invalid
		}
		delete(params, "saved")
		for k, v := range values {
			if params[k] != nil {
				return nil, nil, invalid
			}
			params[k] = v
		}
	}
	if len(params) > 64 || len(url.Values(params).Encode()) > 16384 {
		return nil, nil, invalid
	}
	if params.Get("definition") == "true" {
		copy := maps.Clone(params)
		delete(copy, "definition")
		s.definition = url.Values(copy).Encode()
	}
	for k, vs := range params {
		if len(vs) != 1 {
			return nil, nil, invalid
		}
		v := vs[0]
		var c clause
		switch k {
		case "definition":
			if v != "true" {
				return nil, nil, invalid
			}
		case "cursor":
			if v == "" || len(v) > 256 || params["page"] != nil || params["sort"] != nil || req.ExportAfter != "" {
				return nil, nil, invalid
			}
			s.cursor = v
		case "fields", "facet":
			fields := strings.Split(v, ",")
			for _, name := range fields {
				if !slices.Contains(policy.Fields, name) {
					return nil, nil, invalid
				}
			}
			if k == "fields" {
				s.fields = fields
			} else if len(fields) != 1 || req.Module.Fields[v].Array || req.Module.Fields[v].Structured() {
				return nil, nil, invalid
			} else {
				s.facet = v
			}
		case "search", "fuzzy":
			if s.terms != nil || len(policy.Text) == 0 || len(v) > 256 {
				return nil, nil, invalid
			}
			s.terms = wordsOf(v)
			s.fuzzy = k == "fuzzy"
			if len(s.terms) == 0 || len(s.terms) > 10 {
				return nil, nil, invalid
			}
		case "filter":
			dec := json.NewDecoder(bytes.NewBufferString(v))
			dec.DisallowUnknownFields()
			if dec.Decode(&c) != nil || dec.Decode(new(any)) != io.EOF {
				return nil, nil, invalid
			}
		default:
			field, op, ok := strings.Cut(k, "[")
			if !ok {
				continue
			}
			if !strings.HasSuffix(op, "]") {
				return nil, nil, invalid
			}
			c = clause{Field: field, Op: strings.TrimSuffix(op, "]"), Value: v}
		}
		if k == "filter" || strings.Contains(k, "[") {
			p, err := s.test(req.Module, c, 1)
			if err != nil {
				return nil, nil, err
			}
			s.filters = append(s.filters, p)
		}
		delete(params, k)
	}
	if len(s.terms) > 0 && (s.cursor != "" || req.ExportAfter != "") {
		return nil, nil, invalid
	}
	return s, params, nil
}

func (s *searchPlan) collect(tx Reader, req Request, q Query, w listWindow) ([]Record, int, Record, error) {
	m := req.Module
	if s.cursor != "" {
		q.Sort = nil
		if s.cursor != "start" {
			q.AfterID = s.cursor
		}
		w.omitTotal = true
	}
	if err := s.scope(q, req.Actor); err != nil {
		return nil, 0, nil, err
	}
	rows := []Record{}
	visible := 0
	meta := Record{}
	facets := map[string]int{}
	type scored struct {
		score int
		row   Record
	}
	var ranked []scored
	var failure error
	err := tx.Visit(m.Key, q, func(r Record) bool {
		if !m.Authorize(req.Actor, "find", r) {
			return true
		}
		score := s.score(r)
		if score < 0 {
			return true
		}
		if s.facet != "" && r[s.facet] != nil {
			facets[fmt.Sprint(r[s.facet])]++
			if len(facets) > 1000 {
				failure = bad("Too many facets")
				return false
			}
		}
		if len(s.terms) > 0 {
			if len(ranked) >= 5000 {
				failure = bad("Narrow the search")
				return false
			}
			ranked = append(ranked, scored{score, r})
		} else if visible >= w.start && len(rows) < w.limit {
			rows = append(rows, presentation(m, r, true, req.Grants))
		}
		visible++
		return len(s.terms) > 0 || s.facet != "" || !w.omitTotal || !w.hasNext(visible)
	})
	if err != nil {
		return nil, 0, nil, err
	}
	if failure != nil {
		return nil, 0, nil, failure
	}
	if len(ranked) > 0 {
		slices.SortStableFunc(ranked, func(a, b scored) int { return b.score - a.score })
		for _, item := range ranked[min(w.start, visible):min(w.start+w.limit, visible)] {
			rows = append(rows, presentation(m, item.row, true, req.Grants))
		}
	}
	if len(s.fields) > 0 {
		for _, row := range rows {
			for k := range row {
				if k != m.ID && !slices.Contains(s.fields, k) {
					delete(row, k)
				}
			}
		}
	}
	if s.facet != "" {
		for k, count := range facets {
			if count < s.policy.MinimumGroup {
				delete(facets, k)
			}
		}
		meta["facets"] = facets
	}
	if s.definition != "" {
		meta["definition"] = s.definition
	}
	if s.cursor != "" && visible > w.limit && len(rows) > 0 {
		meta["nextCursor"] = rows[len(rows)-1][m.ID]
	}
	return rows, visible, meta, nil
}

func (s *searchPlan) scope(q Query, actor Record) error {
	for k, claim := range s.policy.Scope {
		id := text(actor, claim)
		if id == "" || q.Equal[k] != "" && q.Equal[k] != id {
			return forbidden
		}
		q.Equal[k] = id
	}
	return nil
}
