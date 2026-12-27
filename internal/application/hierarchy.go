package application

import (
	"errors"
	"reflect"
	"slices"
)

func (a Service) authorizeLinks(tx Reader, m Module, actor, previous, row Record) error {
	var formulas map[string]bool
	if len(m.Calculations) > 0 {
		formulas = m.FormulaReferences()
	}
	for key, f := range m.Fields {
		if !f.AuthorizeLink && !formulas[key] || row[key] == nil || reflect.DeepEqual(previous[key], row[key]) {
			continue
		}
		if !validReferenceShape(f, row[key]) {
			return invalidField(key, "Invalid reference")
		}
		i := slices.IndexFunc(a.modules, func(mod Module) bool { return mod.Key == f.To })
		if i < 0 {
			return forbidden
		}
		target := a.modules[i]
		if target.Authorize == nil || !a.canRead(Request{Module: target, Actor: actor, Grants: a.grants}, "find") {
			return forbidden
		}
		for _, value := range ids(row[key]) {
			parent := value.(string)
			seen := map[string]bool{text(row, m.ID): true}
			depth := 0
			for {
				depth++
				if f.HierarchyDepth > 0 && (depth > f.HierarchyDepth || seen[parent]) {
					return rule("Invalid hierarchy")
				}
				seen[parent] = true
				record, err := tx.Get(f.To, parent)
				if err != nil && !errors.Is(err, ErrNotFound) {
					return err
				}
				if err != nil || record["isArchived"] == true || !target.Authorize(actor, "find", record) {
					return forbidden
				}
				parent = text(record, key)
				if f.HierarchyDepth == 0 || parent == "" {
					break
				}
			}
			if previous != nil && f.HierarchyDepth > 0 {
				if err := subtreeFits(tx, m, key, text(row, m.ID), f.HierarchyDepth-depth); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// A move must leave room for existing descendants too. Keep one bounded
// parent index in memory and avoid a database round trip per descendant.
func subtreeFits(tx Reader, m Module, key, id string, remaining int) error {
	child := map[string][]string{}
	edges := 0
	err := tx.Visit(m.Key, Query{}, func(r Record) bool {
		if parent := text(r, key); parent != "" {
			child[parent] = append(child[parent], text(r, m.ID))
			edges++
		}
		return edges <= 100000
	})
	if err != nil {
		return err
	}
	if edges > 100000 {
		return rule("Hierarchy exceeds traversal limit")
	}
	level := []string{id}
	for len(level) > 0 {
		if remaining < 0 {
			return rule("Hierarchy depth exceeded")
		}
		var next []string
		for _, parent := range level {
			next = append(next, child[parent]...)
		}
		level = next
		remaining--
	}
	return nil
}
