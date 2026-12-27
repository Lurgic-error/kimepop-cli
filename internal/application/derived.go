package application

import (
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type NumberAllocator interface {
	Allocate(module, field, id, pattern, now string, numbering schema.Numbering) (string, error)
}

func assignNumbers(tx Tx, m Module, row Record, now string) error {
	for _, key := range m.Numbers {
		n := m.Fields[key].Numbering
		if n == nil {
			continue
		}
		if group, ok := tx.(prefetched); ok {
			tx = group.Tx
		}
		unit, ok := tx.(*eventTransaction)
		if !ok {
			return errors.New("missing transaction")
		}
		numbers, ok := unit.Tx.(NumberAllocator)
		if !ok {
			return errors.New("repository does not support numbering")
		}
		instant, err := time.Parse(time.RFC3339Nano, now)
		if err != nil {
			return err
		}
		pattern, err := n.Pattern(instant, row)
		if err != nil {
			return invalidField(key, err.Error())
		}
		value, err := numbers.Allocate(m.Key, key, text(row, m.ID), pattern, now, *n)
		if err != nil {
			return err
		}
		row[key] = value
	}
	return nil
}

func calculate(m Module, r Record) error { return CalculateFormulas(m, r) }

// CalculateFormulas evaluates the compiled graph and its provenance for
// ordinary writes and reviewed repairs. Callers supply a private work record.
func CalculateFormulas(m Module, r Record) error {
	if len(m.Calculations) == 0 {
		return nil
	}
	versions, details := Record{}, Record{}
	for _, name := range m.Calculations {
		f := m.Fields[name]
		// Keep the original calculation terms for the lifetime of a priced record.
		// A new rate applies only to new records. Never reinterpret an old result.
		meta, _ := r["metadata"].(Record)
		prior, _ := meta["calculations"].(Record)
		saved, _ := prior[name].(Record)
		if raw, exists := saved["ratePolicy"]; exists {
			var policy schema.Formula
			data, err := json.Marshal(raw)
			if err != nil || json.Unmarshal(data, &policy) != nil || policy.Op != "tierCharge" || f.Computed.Op != policy.Op || !slices.Equal(f.Computed.Args, policy.Args) || !policy.Rate.Valid() || policy.Version < 1 || policy.Version > f.Computed.Version || policy.Virtual {
				return invalidField(name, "Review the original rate policy before changing this charge.")
			}
			f.Computed = &policy
		}
		value, err := f.Calculate(r)
		if err != nil {
			return invalidField(name, err.Error())
		}
		r[name] = value
		versions[name] = f.Computed.Version
		c := f.Computed
		detail := Record{"op": c.Op, "args": slices.Clone(c.Args), "version": c.Version, "scale": f.Scale, "rounding": c.Rounding}
		if c.Rate != nil {
			detail["ratePolicy"] = *c
			detail["pricedAt"] = r["createdAt"]
			inputs := Record{}
			for _, key := range c.Args {
				inputs[key] = r[key]
			}
			detail["inputs"] = inputs
		}
		if !c.Virtual {
			detail["result"] = value
		}
		details[name] = detail
	}
	meta, _ := r["metadata"].(Record)
	if meta == nil {
		meta = Record{}
		r["metadata"] = meta
	}
	meta["formulaVersions"] = versions
	meta["calculations"] = details
	return nil
}

// The register is append-only. State changes are part of the same record
// revision and audit as the business transition, including its actor and reason.
func numberLifecycle(m Module, previous, row Record, action, reason string) error {
	var states Record
	for _, key := range m.Numbers {
		n := m.Fields[key].Numbering
		if n == nil || (!n.Gapless && n.ReserveUntil == "" && n.VoidOn == "") {
			continue
		}
		if action == "delete" {
			return rule("Numbered records must be retained")
		}
		if states == nil {
			states = Record{}
		}
		meta, _ := previous["metadata"].(Record)
		prior, _ := meta["numberStates"].(Record)
		state := text(prior, key)
		if previous == nil {
			state = "issued"
			if n.ReserveUntil != "" {
				state = "reserved"
			}
		} else if state == "" {
			return rule("Backfill the number register before changing existing records")
		}
		status := text(row, "status")
		switch {
		case state == "void" && status != n.VoidOn && action != "archive":
			return rule("A void number cannot be reactivated")
		case n.VoidOn != "" && status == n.VoidOn && state != "void":
			if reason == "" {
				return rule("A reason is required to void a number")
			}
			state = "void"
		case state == "reserved" && status == n.ReserveUntil:
			state = "issued"
		}
		states[key] = state
	}
	if states != nil {
		meta, _ := row["metadata"].(Record)
		if meta == nil {
			meta = Record{}
			row["metadata"] = meta
		}
		meta["numberStates"] = states
	}
	return nil
}
