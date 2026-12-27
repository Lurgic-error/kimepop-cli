package application

import (
	"slices"
	"strings"
)

// Record actions are hints. Executing a write always checks authorization,
// input, version and lifecycle again in its own transaction.
func (a Service) available(tx Reader, req Request) (any, error) {
	m := req.Module
	if req.Route.Action != "find" || !a.auth.Allows(req.Actor, req.Grants, req.Route.Permission) {
		return nil, forbidden
	}
	row, err := tx.Get(m.Key, req.ID)
	if err != nil {
		return nil, err
	}
	if row["isArchived"] == true {
		return nil, ErrNotFound
	}
	if !m.Authorize(req.Actor, "find", row) {
		return nil, forbidden
	}
	actions := []string{}
	for _, r := range m.Routes {
		if r.Bulk || r.Action == "find" || r.Action == "restore" || r.Action == "unarchive" || !strings.Contains(r.Path, "{"+m.ID+"}") || !a.auth.Allows(req.Actor, req.Grants, r.Permission) {
			continue
		}
		custom, ok := m.CustomActions[r.Action]
		if ok && (custom.Target != "record" || len(custom.From) > 0 && !slices.Contains(custom.From, text(row, "status"))) {
			continue
		}
		if a.auth.Authority != nil && (r.Action == "delete" || (ok || r.Action == "changeStatus") && !independentReviewer(req.Actor, row)) {
			continue
		}
		if r.Action == "update" && m.LockPublished && row["status"] == "published" {
			continue
		}
		if r.Action == "changeStatus" && !slices.ContainsFunc(m.Statuses, func(target string) bool {
			return target != row["status"] && validateStatus(m, target) == nil && transition(m, row, target) == nil
		}) {
			continue
		}
		if m.Authorize(req.Actor, r.Action, detached(row)) {
			actions = append(actions, r.Action)
		}
	}
	slices.Sort(actions)
	return slices.Compact(actions), nil
}
