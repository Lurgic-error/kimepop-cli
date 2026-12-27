package schema

import (
	"fmt"
	"maps"
	"math/big"
	"regexp"
	"slices"
	"strings"
	"time"
)

type Formula struct {
	Rate     *TierRate `json:"rate,omitempty"`
	Virtual  bool      `json:"virtual,omitempty"`
	Op       string    `json:"op"`
	Args     []string  `json:"args"`
	Rounding string    `json:"rounding,omitempty"`
	Version  int       `json:"version"`
}
type Numbering struct {
	Gapless      bool   `json:"gapless,omitempty"`
	ReserveUntil string `json:"reserveUntil,omitempty"`
	VoidOn       string `json:"voidOn,omitempty"`
	Format       string `json:"format"`
	Scope        string `json:"scope,omitempty"`
	Width        int    `json:"width,omitempty"`
	Start        int64  `json:"start,omitempty"`
	FiscalMonth  int    `json:"fiscalMonth,omitempty"`
}

var scopeCode = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func (n Numbering) Pattern(now time.Time, record map[string]any) (string, error) {
	format := n.Format
	if n.Scope != "" {
		scope, _ := record[n.Scope].(string)
		if !scopeCode.MatchString(scope) {
			return "", fmt.Errorf("invalid numbering scope")
		}
		format = strings.ReplaceAll(format, "{scope}", scope)
	}
	fiscal := now.Year()
	if int(now.Month()) < n.FiscalMonth {
		fiscal--
	}
	return strings.NewReplacer("{year}", now.Format("2006"), "{month}", now.Format("2006-01"), "{fiscalYear}", fmt.Sprint(fiscal)).Replace(format), nil
}

// FormulaReferences maps referenced fields to the local snapshots used by formulas.
func (m Module) FormulaReferences() map[string]bool {
	inputs := map[string]bool{}
	for _, f := range m.Fields {
		if f.Computed != nil {
			for _, name := range f.Computed.Args {
				inputs[name] = true
			}
		}
	}
	refs := map[string]bool{}
	for key, f := range m.Fields {
		for local := range f.Copy {
			if inputs[local] {
				refs[key] = true
			}
		}
	}
	return refs
}

// DerivedOrder checks the dependency graph once at generation. The runtime
// executes the resulting topological order without evaluating source code.
func (m Module) DerivedOrder() ([]string, error) {
	var order []string
	snapshots := map[string]bool{}
	for key := range m.FormulaReferences() {
		ref := m.Fields[key]
		if !ref.Checked() || ref.Mode != "snapshot" || ref.Array {
			return nil, fmt.Errorf("formula requires a checked snapshot reference")
		}
		for local := range ref.Copy {
			snapshots[local] = true
		}
	}
	visited := map[string]bool{}
	var visit func(string) error
	visit = func(k string) error {
		f := m.Fields[k]
		if f.Computed == nil {
			return nil
		}
		if done, found := visited[k]; found {
			if !done {
				return fmt.Errorf("formula cycle at %s", k)
			}
			return nil
		}
		if len(visited) >= 64 {
			return fmt.Errorf("too many calculated fields")
		}
		visited[k] = false
		c := f.Computed
		if c.Version < 1 || !slices.Contains([]string{"", "exact", "halfEven", "halfUp", "truncate"}, c.Rounding) || c.Virtual && (f.Unique || f.Index || f.Searchable) {
			return fmt.Errorf("invalid formula for %s", k)
		}
		arity := map[string]int{"add": 2, "subtract": 2, "multiply": 2, "divide": 2, "basisPoints": 2, "countShare": 2, "tierCharge": 3, "sum": 1, "if": 3, "addDays": 2}
		if c.reconciles() {
			arity["tierCharge"]++
		}
		if arity[c.Op] == 0 || len(c.Args) != arity[c.Op] || c.Op == "addDays" && f.Type != "dateOnly" || c.Op != "addDays" && f.Type != "decimal" {
			return fmt.Errorf("incorrect formula result type or arity for %s", k)
		}
		if (c.Op == "tierCharge") != (c.Rate != nil) || c.Rate != nil && (!c.Rate.Valid() || c.Virtual || c.Args[1] == c.Args[2] || c.reconciles() && c.Args[0] == c.Args[3]) {
			return fmt.Errorf("invalid tier rate for %s", k)
		}
		for i, name := range c.Args {
			dep, ok := m.Fields[name]
			valid := dep.Type == "decimal" || dep.Type == "integer" || dep.Type == "percentage"
			switch {
			case c.Op == "tierCharge":
				valid = dep.Public() && dep.ReadPermission == "" && dep.WritePermission == "" && dep.Computed == nil && ((i == 0 || i == 3) && dep.Type == "decimal" || (i == 1 || i == 2) && (dep.Type == "string" || dep.Type == "enum"))
			case c.Op == "countShare":
				valid = dep.Type == "integer"
			case c.Op == "if" && i == 0:
				valid = dep.Type == "boolean"
			case c.Op == "addDays":
				valid = i == 0 && dep.Type == "dateOnly" || i == 1 && dep.Type == "integer"
			}
			if !ok || !valid || dep.Array != (c.Op == "sum") || dep.InputOnly || dep.Internal && dep.Computed == nil && !snapshots[name] || len(dep.VisibleWhen) > 0 {
				return fmt.Errorf("invalid formula input %s", name)
			}
			if err := visit(name); err != nil {
				return err
			}
		}
		visited[k] = true
		order = append(order, k)
		return nil
	}
	for _, key := range slices.Sorted(maps.Keys(m.Fields)) {
		f := m.Fields[key]
		if (f.Computed != nil || f.Numbering != nil) && (f.InputOnly || f.Array || f.Default != nil) {
			return nil, fmt.Errorf("invalid generated field %s", key)
		}
		if (f.Type == "sequence") != (f.Numbering != nil) {
			return nil, fmt.Errorf("sequence requires numbering")
		}
		if n := f.Numbering; n != nil {
			for _, status := range []string{n.ReserveUntil, n.VoidOn} {
				if status != "" && (!slices.Contains(m.Statuses, status) || status == "archived" || status == m.InitialStatus || m.InitialStatus == "" && status == m.Statuses[0] || n.ReserveUntil == n.VoidOn) {
					return nil, fmt.Errorf("invalid numbering lifecycle status %s", status)
				}
			}
			dep := m.Fields[n.Scope]
			if n.Scope != "" && (!dep.Public() || !dep.Required || !dep.Immutable || dep.Array || dep.Type != "string" && dep.Type != "enum") {
				return nil, fmt.Errorf("numbering requires immutable scope")
			}
			format, _ := n.Pattern(time.Time{}, map[string]any{n.Scope: "example"})
			if len(n.Format) > 180 || strings.Count(n.Format, "{number}") != 1 || strings.ContainsAny(strings.ReplaceAll(format, "{number}", ""), "{}") || strings.Contains(n.Format, "{scope}") != (n.Scope != "") || n.Start < 0 || n.Width < 0 || n.Width > 18 || n.FiscalMonth < 0 || n.FiscalMonth > 12 {
				return nil, fmt.Errorf("invalid numbering format")
			}
		}
		if err := visit(key); err != nil {
			return nil, err
		}
	}
	return order, nil
}

func operand(value any) (*big.Rat, error) {
	var raw string
	switch value := value.(type) {
	case string:
		raw = value
	case float64:
		if value != float64(int64(value)) {
			return nil, fmt.Errorf("noninteger operand")
		}
		raw = fmt.Sprint(int64(value))
	case int, int64:
		raw = fmt.Sprint(value)
	default:
		return nil, fmt.Errorf("missing operand")
	}
	if len(raw) > 40 || strings.ContainsAny(raw, "eEpP/") {
		return nil, fmt.Errorf("invalid operand")
	}
	v, ok := new(big.Rat).SetString(raw)
	if !ok {
		return nil, fmt.Errorf("invalid operand")
	}
	return v, nil
}

func (f Field) Calculate(record map[string]any) (string, error) {
	c := f.Computed
	if c == nil || len(c.Args) == 0 {
		return "", fmt.Errorf("missing formula")
	}
	first := record[c.Args[0]]
	if c.Op == "addDays" && len(c.Args) == 2 {
		start, _ := first.(string)
		d, err := time.Parse(time.DateOnly, start)
		days, bad := operand(record[c.Args[1]])
		if err != nil || bad != nil || !days.IsInt() || !days.Num().IsInt64() || days.Num().Int64() < -3652058 || days.Num().Int64() > 3652058 {
			return "", fmt.Errorf("invalid date calculation")
		}
		result := d.AddDate(0, 0, int(days.Num().Int64())).Format(time.DateOnly)
		return result, f.Validate(result)
	}
	if !f.ValidPrecision() {
		return "", fmt.Errorf("invalid precision")
	}
	if c.Op == "tierCharge" {
		return f.charge(record)
	}
	if c.Op == "sum" {
		values, ok := first.([]any)
		if !ok || len(values) > 10000 {
			return "", fmt.Errorf("invalid aggregate input")
		}
		total := new(big.Rat)
		for _, value := range values {
			v, err := operand(value)
			if err != nil {
				return "", err
			}
			total.Add(total, v)
		}
		return f.formatResult(total)
	}
	if c.Op == "if" && len(c.Args) == 3 {
		flag, ok := first.(bool)
		if !ok {
			return "", fmt.Errorf("expected boolean")
		}
		key := c.Args[2]
		if flag {
			key = c.Args[1]
		}
		v, err := operand(record[key])
		if err != nil {
			return "", err
		}
		return f.formatResult(v)
	}
	if len(c.Args) != 2 {
		return "", fmt.Errorf("invalid argument count")
	}
	a, err := operand(first)
	if err != nil {
		return "", err
	}
	b, err := operand(record[c.Args[1]])
	if err != nil {
		return "", err
	}
	switch c.Op {
	case "add":
		a.Add(a, b)
	case "subtract":
		a.Sub(a, b)
	case "multiply":
		a.Mul(a, b)
	case "divide", "basisPoints", "countShare":
		if c.Op == "countShare" && (!a.IsInt() || !b.IsInt() || a.Sign() < 0 || a.Cmp(b) > 0) {
			return "", fmt.Errorf("count must be between zero and the total")
		}
		if b.Sign() == 0 {
			return "", fmt.Errorf("division by zero")
		}
		if c.Op == "basisPoints" || c.Op == "countShare" {
			a.Mul(a, big.NewRat(10000, 1))
		}
		a.Quo(a, b)
	default:
		return "", fmt.Errorf("invalid formula")
	}
	return f.formatResult(a)
}

func (f Field) formatResult(a *big.Rat) (string, error) {
	c := f.Computed
	negative := a.Sign() < 0
	a.Abs(a)
	factor := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(f.Scale)), nil)
	units, remainder := new(big.Int), new(big.Int)
	units.QuoRem(new(big.Int).Mul(a.Num(), factor), a.Denom(), remainder)
	if remainder.Sign() != 0 {
		switch c.Rounding {
		case "halfEven", "halfUp":
			cmp := remainder.Lsh(remainder, 1).Cmp(a.Denom())
			if cmp > 0 || cmp == 0 && (c.Rounding == "halfUp" || units.Bit(0) == 1) {
				units.Add(units, big.NewInt(1))
			}
		case "truncate":
		default:
			return "", fmt.Errorf("rounding required")
		}
	}
	if negative {
		units.Neg(units)
	}
	result := new(big.Rat).SetFrac(units, factor).FloatString(f.Scale)
	return result, f.Validate(result)
}
