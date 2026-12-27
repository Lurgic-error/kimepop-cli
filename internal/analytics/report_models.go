package analytics

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// ReportModel binds one generated definition to a service-owned authorized
// view. Supply only trusted definitions and freshly verified, exact grants.
type ReportModel struct {
	Module schema.Module
	View   string
	Fields []string
}
type reportBinding struct {
	id    string
	links map[string]reportLink
}
type reportLink struct {
	target        ReportQuery
	local, remote string
	forward       bool
	fields        []string
	limit         int
}

func readableModel(m schema.Module, grants []string) bool {
	if m.IAM || m.Storage != "relational" || !allowedNames([]string{m.Key}) {
		return false
	}
	for _, op := range []string{"list", "find"} {
		found := false
		for _, route := range m.Routes {
			if route.Action != op {
				continue
			}
			if found || route.Method != "GET" || route.Permission == "" || !slices.Contains(grants, route.Permission) {
				return false
			}
			found = true
		}
		if !found {
			return false
		}
	}
	return true
}

// ModelReports compiles the relation graph for this request. The views must
// implement all record-level policy, including authorization and lifecycle.
func ModelReports(scope ReportScope, grants []string, definitions ...ReportModel) (map[string]ReportQuery, error) {
	if len(definitions) == 0 {
		return nil, errInput
	}
	reports := make(map[string]ReportQuery, len(definitions))
	models := make(map[string]schema.Module, len(definitions))
	seen := map[string]bool{}
	views := map[string]bool{}
	for _, def := range definitions {
		m := def.Module
		key := strings.ToLower(m.Key)
		q := SQLReport(def.View, scope, def.Fields...)
		if seen[key] || views[strings.ToLower(def.View)] || !readableModel(m, grants) || !q.has(m.ID) {
			return nil, errInput
		}
		for _, field := range q.fields {
			if field == m.ID {
				continue
			}
			f, ok := m.Fields[field]
			if !ok || !f.Public() || f.ReadPermission != "" || f.Array || f.InList != nil && !*f.InList {
				return nil, errInput
			}
		}
		seen[key] = true
		views[strings.ToLower(def.View)] = true
		q.model = &reportBinding{id: m.ID, links: map[string]reportLink{}}
		reports[m.Key], models[m.Key] = q, m
	}
	for name, m := range models {
		q := reports[name]
		keys := slices.Clone(q.fields)
		for alias, rel := range m.Relations {
			target, ok := reports[rel.Module]
			keys = append(keys, alias)
			if !ok || !allowedNames(keys) || rel.Effective != "" || !allowedNames(rel.Fields) || rel.Limit < 0 || rel.Limit > 100 || rel.Forward && rel.Limit > 1 {
				return nil, errInput
			}
			for _, field := range rel.Fields {
				if field == target.model.id || !target.has(field) {
					return nil, errInput
				}
			}
			owner, other := models[rel.Module], name
			local, remote := m.ID, rel.Via
			if rel.Forward {
				owner, other = m, rel.Module
				local, remote = rel.Via, target.model.id
			}
			ref := owner.Fields[rel.Via]
			if !ref.Checked() || ref.OnDelete == "allow" || ref.To != other || !q.has(local) || !target.has(remote) {
				return nil, errInput
			}
			limit := rel.Limit
			if limit == 0 {
				limit = 25
			}
			q.model.links[alias] = reportLink{target: target, local: local, remote: remote, forward: rel.Forward, fields: slices.Concat([]string{target.model.id}, rel.Fields), limit: limit}
		}
	}
	return reports, nil
}

func (q ReportQuery) related(alias string) (reportLink, bool) {
	if q.model == nil || q.text == "" || !q.has(q.model.id) {
		return reportLink{}, false
	}
	link, ok := q.model.links[alias]
	return link, ok && q.has(link.local) && len(q.fields)+1+len(link.fields) <= 64 && q.steps+link.target.steps < 16
}

// RelatedNames returns aliases that survived projection on a model query.
func (q ReportQuery) RelatedNames() []string {
	names := []string{}
	if q.model != nil {
		for name := range maps.Keys(q.model.links) {
			if _, ok := q.related(name); ok {
				names = append(names, name)
			}
		}
	}
	slices.Sort(names)
	return names
}

// SelectRelated returns one public object or nil per parent in one statement.
// Counting target IDs before the join catches ambiguous authorized views even
// when a slice or an outer delivery limit would hide the duplicate.
func (q ReportQuery) SelectRelated(ctx context.Context, db ReportReader, alias string) ([]Row, error) {
	link, ok := q.related(alias)
	if !ok || !link.forward {
		return nil, errInput
	}
	fields := slices.Clone(q.fields)
	expression := "b.*"
	for i, key := range link.fields {
		slot := fmt.Sprintf("kp_target_%d", i)
		fields = append(fields, slot)
		expression += "," + sqlField("d", key) + " AS " + slot
	}
	fields = append(fields, "kp_matches")
	text := "SELECT * FROM (SELECT " + expression + ",d.kp_matches FROM (" + q.source() + ") b LEFT JOIN (SELECT v.*, COUNT(*) OVER (PARTITION BY " + sqlField("v", link.remote) + ") AS kp_matches FROM (" + link.target.text + ") v) d ON " + sqlField("b", link.local) + "=" + sqlField("d", link.remote) + ") p"
	q.args = slices.Concat(q.args, link.target.args)
	q.offset, q.limit = 0, 10001
	rows, err := q.read(ctx, db, q.page(text, false), fields)
	if err != nil {
		return nil, err
	}
	if len(rows) > 10000 {
		return nil, errInput
	}
	seen := map[string]bool{}
	for i, row := range rows {
		if !newModelID(row, q.model.id, seen) {
			return nil, errInput
		}
		parent := subset(row, q.fields)
		parent[alias] = nil
		if count := row["kp_matches"]; count != nil {
			key, ok := row["kp_target_0"].(string)
			if count != int64(1) || !ok || key == "" || key != row[link.local] {
				return nil, errInput
			}
			nested := Row{}
			for j, k := range link.fields {
				nested[k] = row[fields[len(q.fields)+j]]
			}
			parent[alias] = nested
		}
		rows[i] = parent
	}
	return rows, nil
}

func newModelID(row Row, field string, seen map[string]bool) bool {
	id, ok := row[field].(string)
	if !ok || id == "" || seen[id] {
		return false
	}
	seen[id] = true
	return true
}

// PrefetchRelated applies the reviewed per-parent limit in public ID order.
func (q ReportQuery) PrefetchRelated(ctx context.Context, db ReportReader, alias string) ([]Row, error) {
	link, ok := q.related(alias)
	if !ok || link.forward {
		return nil, errInput
	}
	child := link.target.OrderBy(link.target.model.id)
	rows, err := q.Prefetch(ctx, db, alias, link.local, child, link.remote, link.fields...)
	if err != nil {
		return nil, err
	}
	parents, children := map[string]bool{}, map[string]bool{}
	for _, row := range rows {
		if !newModelID(row, q.model.id, parents) {
			return nil, errInput
		}
		items := row[alias].([]Row)
		for _, item := range items {
			if !newModelID(item, child.model.id, children) {
				return nil, errInput
			}
		}
		row[alias] = slices.Clip(items[:min(len(items), link.limit)])
	}
	return rows, nil
}
