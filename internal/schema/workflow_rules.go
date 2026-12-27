package schema

import (
	"fmt"
	"math/big"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Deadline counts elapsed UTC minutes on configured workdays. The compiler
// forbids empty calendars, excessive waits and invalid holiday dates.
func (c *WorkflowCalendar) Deadline(start time.Time, minutes int) time.Time {
	remaining := time.Duration(minutes) * time.Minute
	at := start.UTC()
	if c == nil {
		return at.Add(remaining)
	}
	for range 6000 {
		if remaining <= 0 {
			return at
		}
		day := int(at.Weekday())
		if day == 0 {
			day = 7
		}
		next := time.Date(at.Year(), at.Month(), at.Day()+1, 0, 0, 0, 0, time.UTC)
		if slices.Contains(c.Weekdays, day) && !slices.Contains(c.Holidays, at.Format(time.DateOnly)) {
			span := next.Sub(at)
			if remaining <= span {
				return at.Add(remaining)
			}
			remaining -= span
		}
		at = next
	}
	return time.Time{}
}

func PresentFact(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case string:
		return strings.TrimSpace(x) != ""
	case []any:
		return len(x) > 0
	default:
		return true
	}
}
func workflowDecimal(value any) *big.Rat {
	var text string
	switch x := value.(type) {
	case string:
		if !workflowAmount.MatchString(x) {
			return nil
		}
		text = x
	case float64:
		text = strconv.FormatFloat(x, 'g', -1, 64)
	case int, int64:
		text = fmt.Sprint(x)
	default:
		return nil
	}
	n, ok := new(big.Rat).SetString(text)
	if !ok {
		return nil
	}
	return n
}
func (c WorkflowCondition) number(facts map[string]any) *big.Rat {
	value := facts[c.Field]
	if c.Calc == "count" || c.Calc == "sum" {
		values, ok := value.([]any)
		if !ok {
			return nil
		}
		if c.Calc == "count" {
			return new(big.Rat).SetInt64(int64(len(values)))
		}
		acc := new(big.Rat)
		for _, item := range values {
			n := workflowDecimal(item)
			if n == nil {
				return nil
			}
			acc.Add(acc, n)
		}
		return acc
	}
	lhs := workflowDecimal(value)
	if lhs == nil || c.Calc == "" {
		return lhs
	}
	rhs := workflowDecimal(facts[c.WithField])
	if rhs == nil {
		return nil
	}
	switch c.Calc {
	case "add":
		return lhs.Add(lhs, rhs)
	case "subtract":
		return lhs.Sub(lhs, rhs)
	case "multiply":
		return lhs.Mul(lhs, rhs)
	}
	return nil
}
func workflowInstant(v any) (time.Time, bool) {
	if d, ok := v.(time.Time); ok {
		return d, true
	}
	s, ok := v.(string)
	if !ok {
		return time.Time{}, false
	}
	for _, layout := range []string{time.DateOnly, time.RFC3339Nano} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC().Truncate(time.Millisecond), true
		}
	}
	return time.Time{}, false
}

// The second result distinguishes false from an absent or invalid fact.
// Negation must never turn a missing decision input into an approval.
func (m Module) matchesCondition(c WorkflowCondition, facts map[string]any, now time.Time, trace *strings.Builder) (bool, bool) {
	if c.Not != nil {
		match, known := m.matchesCondition(*c.Not, facts, now, trace)
		return !match, known
	}
	if c.All != nil || c.Any != nil {
		group, decisive := c.All, false
		if c.Any != nil {
			group, decisive = c.Any, true
		}
		complete := len(group) > 0
		for i, child := range group {
			result, known := m.matchesCondition(child, facts, now, trace)
			if known && result == decisive {
				if trace != nil {
					skipComparisons(trace, group[i+1:])
				}
				return decisive, true
			}
			complete = complete && known
		}
		return !decisive, complete
	}
	result, known := m.compareFact(c, facts, now)
	if trace != nil {
		switch {
		case !known:
			trace.WriteByte('U')
		case result:
			trace.WriteByte('T')
		default:
			trace.WriteByte('F')
		}
	}
	return result, known
}

// Preserve the declared positions, even for nested short circuits. Do not
// evaluate an operand or emit its name when the result is already known.
func skipComparisons(trace *strings.Builder, group []WorkflowCondition) {
	for _, c := range group {
		for c.Not != nil {
			c = *c.Not
		}
		switch {
		case c.All != nil:
			skipComparisons(trace, c.All)
		case c.Any != nil:
			skipComparisons(trace, c.Any)
		default:
			trace.WriteByte('S')
		}
	}
}

func (m Module) compareFact(c WorkflowCondition, facts map[string]any, now time.Time) (bool, bool) {
	left, exists := facts[c.Field]
	if c.Op == "absent" {
		return !exists, true
	}
	if c.Op == "null" {
		return exists && left == nil, true
	}
	if c.Op == "present" {
		return PresentFact(left), true
	}
	if c.Op == "missing" {
		return !PresentFact(left), true
	}
	if left == nil {
		return false, false
	}
	right := any(c.Value)
	if c.CompareField != "" {
		right = facts[c.CompareField]
	}
	typ := m.ruleType(c.Field)
	var order int
	switch {
	case workflowQuantity(typ) || c.Calc == "count":
		a, b := c.number(facts), workflowDecimal(right)
		if a == nil || b == nil {
			return false, false
		}
		order = a.Cmp(b)
	case workflowDate(typ):
		if c.Op == "beforeNow" || c.Op == "afterNow" {
			right = now.UTC().Truncate(time.Millisecond)
			if typ == "dateOnly" {
				right = now.UTC().Format(time.DateOnly)
			}
		}
		a, ok := workflowInstant(left)
		b, good := workflowInstant(right)
		if !ok || !good {
			return false, false
		}
		order = a.Compare(b)
	default:
		if right == nil {
			return false, false
		}
		order = strings.Compare(fmt.Sprint(left), fmt.Sprint(right))
	}
	switch c.Op {
	case "eq":
		return order == 0, true
	case "ne":
		return order != 0, true
	case "gt", "afterNow":
		return order > 0, true
	case "lt", "beforeNow":
		return order < 0, true
	case "gte":
		return order >= 0, true
	case "lte":
		return order <= 0, true
	}
	return false, false
}

func (m Module) PassesRule(r WorkflowRule, facts map[string]any, now time.Time) bool {
	passed, _ := m.EvaluateRulePath(r, facts, now)
	return passed
}

// EvaluateRulePath lets generated scenario tests check the exact branch.
// Return only a stable category or a one-based table position, never values.
func (m Module) EvaluateRulePath(r WorkflowRule, facts map[string]any, now time.Time) (bool, ScenarioPath) {
	return m.rulePath(r, facts, now, nil)
}

// EvaluateRuleTrace serves generated synthetic tests. Each comparison has a
// position and a categorical result before negation. The test runner marks
// trailing unvisited positions as skipped. Application requests use no trace.
func (m Module) EvaluateRuleTrace(r WorkflowRule, facts map[string]any, now time.Time) (bool, string, string) {
	var trace strings.Builder
	passed, path := m.rulePath(r, facts, now, &trace)
	return passed, string(path), trace.String()
}

func (m Module) rulePath(r WorkflowRule, facts map[string]any, now time.Time, trace *strings.Builder) (bool, ScenarioPath) {
	day := now.UTC().Format(time.DateOnly)
	if r.Start > day || r.End != "" && r.End < day {
		return false, "inactive"
	}
	if r.Match != "" || r.Outcomes != nil {
		if len(r.Outcomes) != len(r.Condition.Any) || (r.Match != "unique" && r.Match != "first") {
			return false, "unknown"
		}
		found := -1
		for i, row := range r.Condition.Any {
			yes, known := m.matchesCondition(row, facts, now, trace)
			if !known {
				return false, "unknown"
			}
			if yes {
				if found >= 0 {
					return false, "ambiguous"
				}
				found = i
				if r.Match == "first" {
					break
				}
			}
		}
		if found < 0 {
			return false, "unmatched"
		}
		return r.Outcomes[found] == "allow", ScenarioPath("case:" + strconv.Itoa(found+1))
	}
	passed, known := m.matchesCondition(r.Condition, facts, now, trace)
	if !known {
		return false, "unknown"
	}
	if passed {
		return true, "condition:true"
	}
	return false, "condition:false"
}
