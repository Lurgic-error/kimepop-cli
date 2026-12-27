package schema

import (
	"errors"
	"fmt"
	"math/big"
	"math/bits"
	"slices"
)

// A table has at most 50 rows. One bit per row describes all cases matching
// a possible value in one column. Only the boundaries and their neighbours
// can change that set. Intersect the sets for the two independent columns
// to detect overlapping rows and rows hidden by a union of earlier cases.
func decisionMasks(rows []WorkflowCondition, col int, typ string) (map[uint64]bool, error) {
	values := make([]*big.Int, len(rows))
	categories := map[string]int64{}
	for i, row := range rows {
		c := row.All[col]
		switch {
		case workflowQuantity(typ):
			v := workflowDecimal(c.Value)
			if v == nil {
				return nil, errors.New("invalid decision number")
			}
			if typ != "integer" {
				// Policy literals have at most 38 fractional digits. Scale exactly.
				v.Mul(v, new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(38), nil)))
			}
			values[i] = v.Num()
		case workflowDate(typ):
			at, ok := workflowInstant(c.Value)
			if !ok {
				return nil, errors.New("invalid decision date")
			}
			values[i] = big.NewInt(at.UnixMilli())
		default:
			if _, ok := categories[c.Value]; !ok {
				categories[c.Value] = int64(len(categories))
			}
			values[i] = big.NewInt(categories[c.Value])
		}
	}
	var step int64 = 1
	if typ == "dateOnly" {
		step = 86400000
	}
	masks := map[uint64]bool{}
	for _, bound := range values {
		for _, offset := range []int64{-step, 0, step} {
			if len(categories) > 0 && offset != 0 {
				continue
			}
			x := new(big.Int).Add(bound, big.NewInt(offset))
			var mask uint64
			for i, value := range values {
				cmp := x.Cmp(value)
				op := rows[i].All[col].Op
				if op == "eq" && cmp == 0 || op == "gt" && cmp > 0 || op == "gte" && cmp >= 0 || op == "lt" && cmp < 0 || op == "lte" && cmp <= 0 {
					mask |= 1 << i
				}
			}
			if mask != 0 {
				masks[mask] = true
			}
		}
	}
	return masks, nil
}

func (m Module) validateDecision(r WorkflowRule) error {
	rows := r.Condition.Any
	invalid := errors.New("invalid decision table or outcome")
	if (r.Match != "unique" && r.Match != "first") || len(rows) == 0 || len(rows) > 50 || len(r.Outcomes) != len(rows) {
		return invalid
	}
	cols := rows[0].All
	if len(cols) < 1 || len(cols) > 2 || len(cols) == 2 && cols[0].Field == cols[1].Field {
		return invalid
	}
	for i, row := range rows {
		if len(row.All) != len(cols) || r.Outcomes[i] != "allow" && r.Outcomes[i] != "deny" {
			return invalid
		}
		for j, c := range row.All {
			typ := m.ruleType(c.Field)
			ordered := (workflowQuantity(typ) || workflowDate(typ)) && slices.Contains([]string{"lt", "lte", "gt", "gte"}, c.Op)
			if c.Field != cols[j].Field || c.Op != "eq" && !ordered || c.CompareField != "" || c.Calc != "" || c.Value == "" {
				return invalid
			}
		}
	}
	all := uint64(1)<<len(rows) - 1
	columns := [2]map[uint64]bool{nil, {all: true}}
	for j, c := range cols {
		masks, err := decisionMasks(rows, j, m.ruleType(c.Field))
		if err != nil {
			return err
		}
		columns[j] = masks
	}
	var reachable uint64
	for a := range columns[0] {
		for b := range columns[1] {
			hits := a & b
			if hits == 0 {
				continue
			}
			first := hits & -hits
			if r.Match == "unique" && first != hits {
				return errors.New("ambiguous decision table")
			}
			reachable |= first
		}
	}
	if reachable != all {
		return fmt.Errorf("unreachable decision row %d", bits.TrailingZeros64(all&^reachable)+1)
	}
	return nil
}
