// Package inspections applies offline findings using revision checks.
package inspections

import (
	"errors"
	"slices"
	"time"
)

var ErrInspection = errors.New("invalid or stale inspection")

type Finding struct {
	Item, Note, Evidence, Class, Correction string
	Deadline                                time.Time
}
type Visit struct {
	Site, Inspector string
	Scheduled       time.Time
	Items           []string
	History         []Finding
	Submissions     map[string]Finding
}
type Report struct {
	Score             int
	History, Escalate []Finding
}

func Plan(site, inspector string, at time.Time, items []string) (*Visit, error) {
	if site == "" || inspector == "" || at.IsZero() || len(items) == 0 {
		return nil, ErrInspection
	}
	for i, k := range items {
		if k == "" || slices.Contains(items[:i], k) {
			return nil, ErrInspection
		}
	}
	return &Visit{site, inspector, at, slices.Clone(items), nil, map[string]Finding{}}, nil
}
func (v *Visit) Sync(actor, id string, version int, f Finding) error {
	if actor != v.Inspector || id == "" || actor == "" {
		return ErrInspection
	}
	if prev, ok := v.Submissions[id]; ok && prev == f {
		return nil
	} else if ok {
		return ErrInspection
	}
	if version != len(v.History) || !slices.Contains(v.Items, f.Item) || f.Note == "" {
		return ErrInspection
	}
	if f.Class != "pass" && (!slices.Contains([]string{"minor", "major", "critical"}, f.Class) || f.Correction == "" || f.Evidence == "" || !f.Deadline.After(v.Scheduled)) {
		return ErrInspection
	}
	v.History = append(v.History, f)
	v.Submissions[id] = f
	return nil
}
func (v *Visit) latest() map[string]Finding {
	latest := map[string]Finding{}
	for _, f := range v.History {
		latest[f.Item] = f
	}
	return latest
}
func (v *Visit) Report(now time.Time) Report {
	r := Report{History: slices.Clone(v.History)}
	for _, f := range v.latest() {
		if f.Class == "pass" {
			r.Score += 100
		} else if !now.Before(f.Deadline) {
			r.Escalate = append(r.Escalate, f)
		}
	}
	r.Score /= max(1, len(v.Items))
	return r
}
func (v *Visit) FollowUp(actor string, at time.Time) (*Visit, error) {
	latest := v.latest()
	var items []string
	for _, k := range v.Items {
		if latest[k].Class != "pass" {
			items = append(items, k)
		}
	}
	if !at.After(v.Scheduled) {
		return nil, ErrInspection
	}
	return Plan(v.Site, actor, at, items)
}
