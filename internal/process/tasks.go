package process

import (
	"cmp"
	"errors"
	"slices"
	"strings"
	"time"
)

type Worker struct {
	Principal
	Absent Interval
}
type Directory map[string]Worker

type Activity struct {
	At                                time.Time
	Actor, Kind, Target, Reason, File string
}
type Task struct {
	ID, Department, Role, Maker, Assigned    string
	Priority                                 int
	Depends, Checklist, Checked, Attachments []string
	NeedsProof, Accepted                     bool
	Due, Completed                           time.Time
	History                                  []Activity
}
type TaskCommand struct{ Kind, Target, Reason, File string }
type Queue struct {
	Tenant string
	Tasks  map[string]Task
	Cursor map[string]string
}
type Statistics struct{ Done, Overdue, Open int }

var errTask = errors.New("task unavailable or unauthorized")

func unique(items []string) bool {
	seen := map[string]bool{}
	for _, s := range items {
		if strings.TrimSpace(s) == "" || seen[s] {
			return false
		}
		seen[s] = true
	}
	return true
}
func (q *Queue) Add(p Principal, t Task, at time.Time) error {
	if !p.allows(q.Tenant, "task:manage") || p.Automated || !identifier.MatchString(t.ID) || q.Tasks[t.ID].ID != "" || t.Maker == "" || t.Assigned != "" || t.Accepted || !t.Completed.IsZero() || len(t.History)+len(t.Checked)+len(t.Attachments) != 0 || !unique(t.Depends) || !unique(t.Checklist) || at.IsZero() || !t.Due.IsZero() && !t.Due.After(at) {
		return errTask
	}
	for _, id := range t.Depends {
		if q.Tasks[id].ID == "" {
			return errTask
		}
	}
	t.Depends = slices.Clone(t.Depends)
	t.Checklist = slices.Clone(t.Checklist)
	t.History = []Activity{{At: at, Kind: "create", Actor: p.ID}}
	if q.Tasks == nil {
		q.Tasks = map[string]Task{}
	}
	q.Tasks[t.ID] = t
	return nil
}
func (q Queue) ready(t Task) bool {
	if t.ID == "" || !t.Completed.IsZero() {
		return false
	}
	for _, id := range t.Depends {
		if q.Tasks[id].Completed.IsZero() {
			return false
		}
	}
	return true
}
func (d Directory) eligible(tenant, id, role, department, maker, grant string, at time.Time) bool {
	w, ok := d[id]
	return ok && w.ID == id && id != maker && !w.Automated && w.allows(tenant, grant) && (w.Absent == (Interval{}) || w.Absent.valid() && !w.Absent.Includes(at)) && (role == "" || slices.Contains(w.Roles, role)) && (department == "" || slices.Contains(w.Departments, department))
}

func (q Queue) Inbox(p Principal, d Directory, view string, at time.Time) []Task {
	if !p.allows(q.Tenant, "task:work") || p.Automated {
		return nil
	}
	var result []Task
	for _, t := range q.Tasks {
		if !q.ready(t) || !d.eligible(q.Tenant, p.ID, t.Role, t.Department, t.Maker, "task:work", at) {
			continue
		}
		if view == "mine" && t.Assigned == p.ID || view == "shared" && t.Assigned == "" || view != "" && view != "mine" && view != "shared" && view == t.Department && (t.Assigned == "" || t.Assigned == p.ID) {
			item, err := clone(t)
			if err == nil {
				result = append(result, item)
			}
		}
	}
	slices.SortFunc(result, func(a, b Task) int { return cmp.Or(cmp.Compare(b.Priority, a.Priority), cmp.Compare(a.ID, b.ID)) })
	return result
}

func (q Queue) pick(t Task, d Directory, kind string, at time.Time) string {
	var ids []string
	for id := range d {
		if d.eligible(q.Tenant, id, t.Role, t.Department, t.Maker, "task:work", at) {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return ""
	}
	slices.Sort(ids)
	if kind == "roundRobin" {
		cursor := q.Cursor[t.Department]
		for _, id := range ids {
			if id > cursor {
				return id
			}
		}
		return ids[0]
	}
	count := map[string]int{}
	for _, task := range q.Tasks {
		if task.Completed.IsZero() {
			count[task.Assigned]++
		}
	}
	return slices.MinFunc(ids, func(a, b string) int { return cmp.Compare(count[a], count[b]) })
}

// Change operates on a private, revision-checked unit of work. Reminders
// and escalations yield history entries for the owning service's outbox.
func (q *Queue) Change(p Principal, d Directory, id string, c TaskCommand, at time.Time, files FileAccess) error {
	t := q.Tasks[id]
	if !q.ready(t) || at.IsZero() || len(t.History) == 0 || at.Before(t.History[len(t.History)-1].At) {
		return errTask
	}
	manages := p.allows(q.Tenant, "task:manage") && !p.Automated
	valid := func(id string) bool { return d.eligible(q.Tenant, id, t.Role, t.Department, t.Maker, "task:work", at) }
	works := p.allows(q.Tenant, "task:work") && !p.Automated && valid(p.ID)
	if c.Kind != "attach" && c.File != "" {
		return errTask
	}
	switch c.Kind {
	case "claim":
		if !works || t.Assigned != "" {
			return errTask
		}
		t.Assigned = p.ID
	case "assign", "escalate", "roundRobin", "leastBusy":
		if !manages || strings.TrimSpace(c.Reason) == "" {
			return errTask
		}
		if c.Kind == "escalate" && (t.Due.IsZero() || !at.After(t.Due)) {
			return errTask
		}
		if c.Kind == "roundRobin" || c.Kind == "leastBusy" {
			if t.Assigned != "" {
				return errTask
			}
			c.Target = q.pick(t, d, c.Kind, at)
		}
		if !valid(c.Target) || c.Target == t.Assigned {
			return errTask
		}
		if c.Kind == "roundRobin" {
			if q.Cursor == nil {
				q.Cursor = map[string]string{}
			}
			q.Cursor[t.Department] = c.Target
		}
		t.Assigned, t.Accepted = c.Target, false
	case "remind":
		if !manages || t.Assigned == "" {
			return errTask
		}
		c.Target = t.Assigned
	default:
		if !works || t.Assigned != p.ID {
			return errTask
		}
		switch c.Kind {
		case "accept":
			if t.Accepted {
				return errTask
			}
			t.Accepted = true
		case "reject":
			if strings.TrimSpace(c.Reason) == "" {
				return errTask
			}
			t.Assigned, t.Accepted = "", false
		case "attach":
			if files == nil || c.File == "" || !files(p, id, c.File) || slices.Contains(t.Attachments, c.File) {
				return errTask
			}
			t.Attachments = append(t.Attachments, c.File)
		case "check":
			if !t.Accepted || !slices.Contains(t.Checklist, c.Target) || slices.Contains(t.Checked, c.Target) {
				return errTask
			}
			t.Checked = append(t.Checked, c.Target)
		case "comment":
			if strings.TrimSpace(c.Reason) == "" {
				return errTask
			}
		case "complete":
			if !t.Accepted || len(t.Checklist) != len(t.Checked) || t.NeedsProof && len(t.Attachments) == 0 {
				return errTask
			}
			t.Completed = at
		default:
			return errTask
		}
	}
	t.History = append(t.History, Activity{at, p.ID, c.Kind, c.Target, c.Reason, c.File})
	q.Tasks[id] = t
	return nil
}

func (q Queue) Stats(p Principal, at time.Time) (Statistics, error) {
	if !p.allows(q.Tenant, "task:manage") {
		return Statistics{}, errTask
	}
	var s Statistics
	for _, t := range q.Tasks {
		if !t.Completed.IsZero() {
			s.Done++
			continue
		}
		s.Open++
		if !t.Due.IsZero() && at.After(t.Due) {
			s.Overdue++
		}
	}
	return s, nil
}
