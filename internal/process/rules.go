package process

import (
	"errors"
	"fmt"
	"math/big"
	"regexp"
	"slices"
	"strings"
	"time"
)

type Facts map[string]string
type Condition struct{ Field, Op, Value string }
type Rule struct {
	ID              string
	Needs           []string
	When            []Condition
	Priority, Score int
	Result          string
	Unique          bool
}
type Table []Rule
type RuleFixture struct {
	Input  Facts
	Result string
	Score  int
}
type Explanation struct {
	Rule    string
	Matched bool
	Reason  string
}
type Decision struct {
	Tenant, Resource, Operator string
	Rule, Result               string
	Score, Version             int
	BusinessTime, AsOf         time.Time
	Trace                      []Explanation
	Original, Reviewer, Reason string
	ReviewedAt                 time.Time
}

var errRule = errors.New("invalid rule, dependency or decision")
var identifier = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_.-]{0,127}$`)
var number = regexp.MustCompile(`^-?[0-9]+([.][0-9]+)?$`)

func decimal(s string) (*big.Rat, error) {
	if len(s) > 128 || !number.MatchString(s) {
		return nil, errRule
	}
	n, ok := new(big.Rat).SetString(s)
	if !ok {
		return nil, errRule
	}
	return n, nil
}
func (c Condition) match(f Facts) (bool, error) {
	input, ok := f[c.Field]
	if !ok || !identifier.MatchString(c.Field) || len(input) > 4096 || len(c.Value) > 4096 {
		return false, errRule
	}
	switch c.Op {
	case "eq":
		return input == c.Value, nil
	case "ne":
		return input != c.Value, nil
	}
	a, err := decimal(input)
	if err != nil {
		return false, err
	}
	b, err := decimal(c.Value)
	if err != nil {
		return false, err
	}
	switch c.Op {
	case "lt":
		return a.Cmp(b) < 0, nil
	case "lte":
		return a.Cmp(b) <= 0, nil
	case "gt":
		return a.Cmp(b) > 0, nil
	case "gte":
		return a.Cmp(b) >= 0, nil
	case "equal":
		return a.Cmp(b) == 0, nil
	}
	return false, errRule
}

func (t Table) order() ([]Rule, error) {
	if len(t) == 0 || len(t) > 512 {
		return nil, errRule
	}
	ids := map[string]Rule{}
	priorities := map[int]bool{}
	for _, r := range t {
		if !identifier.MatchString(r.ID) || ids[r.ID].ID != "" || r.Unique != t[0].Unique || !r.Unique && priorities[r.Priority] || len(r.When) == 0 || len(r.When) > 64 || len(r.Needs) > 64 || r.Score > 1000000 || r.Score < -1000000 || strings.TrimSpace(r.Result) == "" || len(r.Result) > 256 {
			return nil, errRule
		}
		for _, c := range r.When {
			if _, err := c.match(Facts{c.Field: c.Value}); err != nil {
				return nil, err
			}
		}
		ids[r.ID] = r
		priorities[r.Priority] = true
	}
	var order []Rule
	state := map[string]int{}
	var visit func(string) bool
	visit = func(id string) bool {
		if state[id] != 0 {
			return state[id] == 2
		}
		r, ok := ids[id]
		if !ok {
			return false
		}
		state[id] = 1
		for _, dep := range r.Needs {
			if !visit(dep) {
				return false
			}
		}
		state[id] = 2
		order = append(order, r)
		return true
	}
	for _, r := range t {
		if !visit(r.ID) {
			return nil, errRule
		}
	}
	return order, nil
}
func (t Table) Validate() error { _, err := t.order(); return err }
func (t Table) Propose(h *History[Table], p Principal, at time.Time, valid Interval, prior int, reason string) error {
	if h == nil || t.Validate() != nil {
		return errRule
	}
	return h.Propose(p, at, valid, t, prior, reason)
}

// Simulate is side-effect free. All matching rules contribute to the score.
// The highest priority determines the result. No match grants nothing.
func (t Table) Simulate(f Facts) (Decision, error) {
	ordered, err := t.order()
	if err != nil {
		return Decision{}, err
	}
	var d Decision
	var priority int
	passed := map[string]bool{}
	for _, r := range ordered {
		why := "matched"
		for _, dep := range r.Needs {
			if !passed[dep] {
				why = "requires " + dep
				break
			}
		}
		if why == "matched" {
			for _, c := range r.When {
				ok, err := c.match(f)
				if err != nil {
					return Decision{}, err
				}
				if !ok {
					why = c.Field + " failed " + c.Op
					break
				}
			}
		}
		passed[r.ID] = why == "matched"
		d.Trace = append(d.Trace, Explanation{r.ID, passed[r.ID], why})
		if !passed[r.ID] {
			continue
		}
		if r.Unique && d.Rule != "" {
			return Decision{}, errors.New("multiple matches for unique decision")
		}
		d.Score += r.Score
		if d.Rule == "" || r.Priority > priority {
			d.Rule, d.Result, priority = r.ID, r.Result, r.Priority
		}
	}
	return d, nil
}
func (t Table) Check(fixtures []RuleFixture) error {
	if len(fixtures) == 0 {
		return errRule
	}
	for i, fixture := range fixtures {
		d, err := t.Simulate(fixture.Input)
		if err != nil || d.Result != fixture.Result || d.Score != fixture.Score {
			return fmt.Errorf("fixture %d failed", i)
		}
	}
	return nil
}
func Evaluate(h History[Table], p Principal, input Facts, business, asOf time.Time) (Decision, error) {
	if !p.allows(h.Tenant, h.Resource+":run") {
		return Decision{}, errRule
	}
	r, ok := h.At(business, asOf)
	if !ok {
		return Decision{}, errRule
	}
	d, err := r.Value.Simulate(input)
	if err != nil {
		return Decision{}, err
	}
	d.Operator, d.Tenant, d.Resource, d.Version, d.BusinessTime, d.AsOf = p.ID, p.Tenant, h.Resource, r.Number, business, asOf
	return d, nil
}
func (d Decision) Override(p Principal, at time.Time, result, reason string) (Decision, error) {
	if d.Version == 0 || d.Operator == p.ID || d.Reviewer != "" || p.Automated || !p.allows(d.Tenant, d.Resource+":override") || at.Before(d.AsOf) || strings.TrimSpace(reason) == "" || strings.TrimSpace(result) == "" || result == d.Result {
		return d, errRule
	}
	d.Trace = slices.Clone(d.Trace)
	d.Original, d.Result, d.Reviewer, d.Reason, d.ReviewedAt = d.Result, result, p.ID, reason, at
	return d, nil
}
