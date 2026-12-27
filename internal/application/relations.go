package application

import (
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func (a Service) readRelations(tx Reader, req Request) (any, Record, error) {
	if len(req.Module.Relations) == 0 || req.Route.Action == "lookup" || req.Query["expand"] == nil && req.Query["asOf"] == nil {
		return read(tx, req)
	}
	names := strings.Split(req.Query.Get("expand"), ",")
	if len(names) > 5 || len(req.Query["expand"]) != 1 || len(req.Query["asOf"]) > 1 {
		return nil, nil, bad("Invalid expansion")
	}
	date := time.Now().UTC().Format(time.DateOnly)
	if req.Query["asOf"] != nil {
		date = req.Query.Get("asOf")
		if _, err := time.Parse(time.DateOnly, date); err != nil {
			return nil, nil, bad("Invalid asOf")
		}
	}
	req.Query = maps.Clone(req.Query)
	delete(req.Query, "expand")
	delete(req.Query, "asOf")
	data, meta, err := read(tx, req)
	if err != nil {
		return nil, nil, err
	}
	parents, ok := data.([]Record)
	if !ok {
		parents = []Record{data.(Record)}
	}
	for _, r := range parents {
		r["relations"] = Record{}
	}
	for i, name := range names {
		rel, ok := req.Module.Relations[name]
		if !ok || slices.Contains(names[:i], name) {
			return nil, nil, bad("Invalid expansion")
		}
		if err := a.expand(tx, req, parents, name, rel, date); err != nil {
			return nil, nil, err
		}
	}
	return data, meta, nil
}

// Read at most one cursor per relationship. Apply the child policy before
// either increasing a count or adding a projected record.
func (a Service) expand(tx Reader, req Request, parents []Record, name string, rel schema.Relation, date string) error {
	i := slices.IndexFunc(a.modules, func(m Module) bool { return m.Key == rel.Module })
	if i < 0 {
		return forbidden
	}
	m := a.modules[i]
	child := Request{Module: m, Actor: req.Actor, Grants: req.Grants}
	if m.Authorize == nil || !a.canRead(child, "find") || !a.canRead(child, "list") {
		return forbidden
	}
	limit := rel.Limit
	if limit == 0 {
		limit = 25
	}
	q := Query{ReferenceField: rel.Via, Equal: map[string]string{"isArchived": "false"}}
	parentKey, resultKey := req.Module.ID, rel.Via
	if rel.Forward {
		parentKey, resultKey = rel.Via, m.ID
		q.ReferenceField = ""
		q.From = &SourceLink{Module: req.Module.Key, Field: rel.Via}
	}
	results := map[string]Record{}
	for _, parent := range parents {
		// Link only values visible in the requested projection. A missing
		// link and an inaccessible target have the same empty result.
		key := text(parent, parentKey)
		result := results[key]
		if result == nil {
			result = Record{"count": 0, "items": []Record{}}
			if key != "" {
				results[key] = result
			}
		}
		if q.From != nil && key != "" {
			q.From.IDs = append(q.From.IDs, text(parent, req.Module.ID))
		}
		parent["relations"].(Record)[name] = result
	}
	if len(results) == 0 {
		return nil
	}
	q.IDs = slices.Sorted(maps.Keys(results))
	return tx.Visit(m.Key, q, func(row Record) bool {
		result := results[text(row, resultKey)]
		if result == nil || row["isArchived"] == true || !m.Authorize(req.Actor, "find", row) {
			return true
		}
		if rel.Effective != "" {
			period, _ := row[rel.Effective].(Record)
			if text(period, "start") == "" || text(period, "start") > date || text(period, "end") < date {
				return true
			}
		}
		result["count"] = result["count"].(int) + 1
		items := result["items"].([]Record)
		if len(items) < limit {
			safe := public(m, row, true)
			projected := Record{m.ID: row[m.ID]}
			for _, key := range rel.Fields {
				if value, ok := safe[key]; ok {
					projected[key] = value
				}
			}
			result["items"] = append(items, projected)
		}
		return true
	})
}

// Reuse normal write policies, audit, hooks and transaction boundaries for
// every dependent mutation. A denied child aborts the entire deletion.
func (a Service) dependents(tx Tx, module, id string, actor Record, reason string) error {
	for _, m := range a.modules {
		for _, key := range slices.Sorted(maps.Keys(m.Fields)) {
			f := m.Fields[key]
			if f.To != module || f.OnDelete != "cascade" && f.OnDelete != "unlink" {
				continue
			}
			var rows []Record
			err := tx.Visit(m.Key, Query{Equal: map[string]string{key: id}}, func(row Record) bool { rows = append(rows, row); return len(rows) <= 100 })
			if err != nil {
				return err
			}
			if len(rows) == 0 {
				continue
			}
			if a.depth >= 8 || len(rows) > 100 {
				return rule("Dependent action limit exceeded")
			}
			action := "delete"
			body := Record{"reason": reason}
			if f.OnDelete == "unlink" {
				action = "update"
				body = Record{key: nil}
			}
			index := slices.IndexFunc(m.Routes, func(r schema.Route) bool { return r.Action == action && !r.Bulk })
			req := Request{Module: m, Actor: actor, Grants: a.grants}
			if m.Authorize == nil || index < 0 || !a.canRead(req, "find") || !a.canRead(req, action) {
				return forbidden
			}
			nested := a
			nested.depth++
			for _, row := range rows {
				if !m.Authorize(actor, "find", row) {
					return forbidden
				}
				var meta Record
				if _, err := nested.write(tx, m, m.Routes[index], actor, text(row, m.ID), maps.Clone(body), &meta); err != nil {
					return err
				}
			}
		}
	}
	return nil
}
