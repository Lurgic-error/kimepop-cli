package application

import (
	"maps"
	"math"
	"slices"
	"strings"
)

func read(tx Reader, req Request) (any, Record, error) {
	m, actor, action, id := req.Module, req.Actor, req.Route.Action, req.ID
	if action == "find" {
		r, err := tx.Get(m.Key, id)
		if err != nil {
			return nil, nil, err
		}
		if r["isArchived"] == true {
			return nil, nil, ErrNotFound
		}
		if !m.Authorize(actor, "find", r) {
			return nil, nil, forbidden
		}
		return presentation(m, r, false, req.Grants), nil, nil
	}

	plan, params, err := planSearch(req)
	if err != nil {
		return nil, nil, err
	}
	display := m.ID
	if len(m.Display) > 0 {
		display = m.Display[0]
	}
	q := Query{Equal: map[string]string{"isArchived": "false"}, PrefixField: display, Prefix: strings.TrimSpace(params.Get("q"))}
	if action == "lookup" {
		_, ids := params["ids"]
		_, search := params["q"]
		if ids == search {
			return nil, nil, bad("lookup takes exactly one of ids or q.")
		}
		if search {
			q.Prefix = strings.Join(params["q"], ",")
			if len([]rune(q.Prefix)) > 100 || q.Prefix == "" {
				return nil, nil, bad("q must be 1 to 100 characters.")
			}
			q.Sort = []Order{{Field: q.PrefixField}}
		} else {
			seen := map[string]bool{}
			for _, raw := range params["ids"] {
				for _, token := range strings.Split(raw, ",") {
					id := strings.TrimSpace(token)
					if id != "" && !seen[id] {
						q.IDs = append(q.IDs, id)
						seen[id] = true
					}
				}
			}
			if len(q.IDs) == 0 || len(q.IDs) > 200 {
				return nil, nil, bad("ids must list 1 to 200 ids.")
			}
			delete(q.Equal, "isArchived")
		}
	}
	page, limit := 1.0, 25.0
	sortKey := "-createdAt"
	for k, values := range params {
		if len(values) == 0 || len(values) > 1 && !(action == "lookup" && k == "ids") {
			return nil, nil, bad("Expected one value for " + k)
		}
		value := values[0]
		if action == "lookup" && k != "ids" && k != "q" {
			return nil, nil, bad("Invalid lookup parameter")
		}
		switch k {
		case "q", "ids":
			if k == "ids" && action != "lookup" {
				return nil, nil, bad("Use /lookup for ids")
			}
		case "page", "limit":
			v, ok := decimalValue(value)
			if ok && math.Trunc(v) != v && !req.LegacyPagination {
				return nil, nil, invalidField(k, k+" must be a whole number.")
			}
			if !ok || v == 0 {
				continue
			}
			if k == "page" {
				page = min(1000000, max(1, v))
			} else {
				limit = min(100, max(1, v))
			}
		case "includeArchived":
			if _, exists := params["isArchived"]; exists || value != "true" && value != "false" {
				return nil, nil, bad("Use only one archive filter with true or false")
			}
			if value == "true" {
				delete(q.Equal, "isArchived")
			}
		case "isArchived":
			if value != "true" && value != "false" {
				return nil, nil, bad("Invalid isArchived")
			}
			q.Equal[k] = value
		case "sort":
			sortKey = value
		default:
			f, ok := m.Fields[k]
			if k == "status" && !slices.Contains(m.Statuses, value) {
				return nil, nil, invalidField("status", "status must be one of: "+strings.Join(m.Statuses, ", ")+".")
			}
			if (!ok || !f.ListFilter()) && !(k == "status" && len(m.Statuses) > 0) {
				return nil, nil, bad("Invalid filter " + k)
			}
			if err := q.setFilter(k, value, f.Type == "boolean"); err != nil {
				return nil, nil, err
			}
		}
	}
	if action == "list" {
		var unknown []string
		for _, name := range m.ExtraSortable {
			if f, ok := m.Fields[name]; !ok || f.InputOnly {
				unknown = append(unknown, name)
			}
		}
		if len(unknown) > 0 {
			return nil, nil, invalidField("extraSortable", "extraSortable contains unknown field(s): "+strings.Join(unknown, ", ")+".")
		}
		for _, token := range strings.Fields(strings.ReplaceAll(sortKey, ",", " ")) {
			name := strings.TrimPrefix(token, "-")
			f, ok := m.Fields[name]
			if (!ok || !f.Public()) && name != "createdAt" && name != "lastModifiedAt" && !slices.Contains(m.ExtraSortable, name) {
				return nil, nil, invalidField("sort", `Cannot sort by "`+name+`".`)
			}
			q.Sort = append(q.Sort, Order{Field: name, Descending: strings.HasPrefix(token, "-"), Decimal: f.Type == "decimal" || f.Type == "percentage", Numeric: f.Type == "number" || f.Type == "integer"})
		}
		if req.ExportAfter != "" {
			if len(req.ExportAfter) > 256 || params["sort"] != nil || params["page"] != nil {
				return nil, nil, bad("Use an export cursor without sort or page")
			}
			q.Sort = nil
			if req.ExportAfter != "start" {
				q.AfterID = req.ExportAfter
			}
		}
		window := listWindow{grants: req.Grants, start: int((page - 1) * limit), limit: int(limit), omitTotal: req.OmitTotal}
		var results []Record
		var visible int
		var extra Record
		if plan != nil {
			results, visible, extra, err = plan.collect(tx, req, q, window)
			if plan.cursor != "" {
				req.OmitTotal = true
			}
		} else {
			results, visible, err = window.collect(tx, m, actor, q)
		}
		if err != nil {
			return nil, nil, err
		}
		meta := Record{"page": int(page), "limit": int(limit), "hasNext": window.hasNext(visible), "hasPrev": page > 1}
		if !req.OmitTotal {
			meta["total"] = visible
			meta["pages"] = max(1, (visible+int(limit)-1)/int(limit))
			if req.LegacyPagination {
				pages := max(1, math.Ceil(float64(visible)/limit))
				meta["page"], meta["limit"], meta["pages"], meta["hasNext"] = page, limit, pages, page < pages
			}
		}
		maps.Copy(meta, extra)
		return results, meta, nil
	}
	if m.QueryPolicy != nil {
		if err := (&searchPlan{policy: m.QueryPolicy}).scope(q, actor); err != nil {
			return nil, nil, err
		}
	}
	results := []Record{}
	err = tx.Visit(m.Key, q, func(r Record) bool {
		if !m.Authorize(actor, "find", r) {
			return true
		}
		var parts []string
		for _, k := range m.Display {
			if v, _ := r[k].(string); strings.TrimSpace(v) != "" {
				parts = append(parts, v)
			}
		}
		item := Record{"id": r[m.ID], "label": strings.Join(parts, " "), "isArchived": r["isArchived"]}
		if r["status"] != nil {
			item["status"] = r["status"]
		}
		results = append(results, item)
		return q.Prefix == "" || len(results) < 20
	})
	if err != nil {
		return nil, nil, err
	}

	if len(q.IDs) > 0 {
		byID := map[string]Record{}
		for _, item := range results {
			byID[text(item, "id")] = item
		}
		results = results[:0]
		for _, id := range q.IDs {
			if item := byID[id]; item != nil {
				results = append(results, item)
			}
		}
	}

	return results, nil, nil
}

// Both SQL adapters compare text for scalar fields. Mark booleans so SQLite
// can use its native 0/1 representation without changing string comparisons.
func (q *Query) setFilter(key, value string, boolean bool) error {
	if boolean {
		if value != "true" && value != "false" {
			return bad("Invalid boolean")
		}
		if q.Boolean == nil {
			q.Boolean = map[string]bool{}
		}
		q.Boolean[key] = true
	}
	q.Equal[key] = value
	return nil
}

// The zero value preserves the original unpaged action hook contract.
type listWindow struct {
	grants       []string
	start, limit int
	omitTotal    bool
}

func (w listWindow) hasNext(visible int) bool { return w.limit > 0 && visible > w.start+w.limit }

func (w listWindow) collect(tx Reader, m Module, actor Record, q Query) ([]Record, int, error) {
	results := []Record{}
	visible := 0
	err := tx.Visit(m.Key, q, func(row Record) bool {
		if !m.Authorize(actor, "find", row) {
			return true
		}
		if visible >= w.start && (w.limit == 0 || len(results) < w.limit) {
			results = append(results, presentation(m, row, true, w.grants))
		}
		visible++
		// A denied row cannot consume a page slot or reveal another page.
		return !w.omitTotal || !w.hasNext(visible)
	})
	if err != nil {
		return nil, 0, err
	}
	return results, visible, nil
}
