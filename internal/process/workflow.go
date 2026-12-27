package process

import (
	"errors"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"
)

type Workflow struct {
	Name    string  `json:"name"`
	Version int     `json:"version"`
	Stages  []Stage `json:"stages"`
}
type Stage struct {
	ID        string        `json:"id"`
	Exclusive bool          `json:"exclusive,omitempty"`
	Groups    []ReviewGroup `json:"groups"`
}
type ReviewGroup struct {
	ID         string      `json:"id"`
	Role       string      `json:"role,omitempty"`
	Department string      `json:"department,omitempty"`
	Permission string      `json:"permission"`
	Quorum     int         `json:"quorum"`
	When       []Condition `json:"when,omitempty"`
}
type Vote struct {
	Represented        []string
	Assignee, Delegate string
	Expires            time.Time
	Approvals          []string
}
type Flow struct {
	ID, Tenant, Maker, Status string
	Workflow                  Workflow
	Facts                     Facts
	Plan                      []Stage
	Stage, Revision           int
	Votes                     map[string]Vote
	History                   []FlowEntry
	Files                     []string
}
type FlowEntry struct {
	Activity
	Version      int
	Stage, Group string
}
type FlowCommand struct {
	Kind, Group, Target, Reason, File string
	Until                             time.Time
	Facts                             Facts
}

var errFlow = errors.New("workflow unavailable or invalid decision")

func (w Workflow) Validate() error {
	if w.Version < 1 || !identifier.MatchString(w.Name) || len(w.Stages) == 0 || len(w.Stages) > 128 {
		return errFlow
	}
	ids := map[string]bool{}
	for _, s := range w.Stages {
		if !identifier.MatchString(s.ID) || ids[s.ID] || len(s.Groups) == 0 || len(s.Groups) > 64 {
			return errFlow
		}
		ids[s.ID] = true
		groups := map[string]bool{}
		for i, g := range s.Groups {
			if groups[g.ID] || !identifier.MatchString(g.ID) || g.Quorum < 1 || g.Quorum > 100 || strings.TrimSpace(g.Permission) == "" || g.Permission == "*" || len(g.When) > 64 || s.Exclusive && len(g.When) == 0 && i != len(s.Groups)-1 {
				return errFlow
			}
			groups[g.ID] = true
			for _, c := range g.When {
				if _, err := c.match(Facts{c.Field: c.Value}); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// Simulate resolves exclusive groups in declaration order. Parallel stages
// require every matching group. An empty route fails closed.
func (w Workflow) Simulate(facts Facts) ([]Stage, error) {
	if err := w.Validate(); err != nil {
		return nil, err
	}
	var plan []Stage
	for _, s := range w.Stages {
		step := Stage{ID: s.ID, Exclusive: s.Exclusive}
		for _, g := range s.Groups {
			matched := true
			for _, c := range g.When {
				ok, err := c.match(facts)
				if err != nil {
					return nil, err
				}
				matched = matched && ok
			}
			if matched {
				step.Groups = append(step.Groups, g)
				if s.Exclusive {
					break
				}
			}
		}
		if len(step.Groups) == 0 {
			return nil, errFlow
		}
		plan = append(plan, step)
	}
	return clone(plan)
}
func (w Workflow) Start(id string, p Principal, at time.Time, facts Facts) (Flow, error) {
	if !p.allows(p.Tenant, "flow:submit") || p.Automated || at.IsZero() || id == "" {
		return Flow{}, errFlow
	}
	plan, err := w.Simulate(facts)
	if err != nil {
		return Flow{}, err
	}
	f := Flow{ID: id, Tenant: p.Tenant, Maker: p.ID, Workflow: w, Plan: plan, Facts: facts, Status: "active", Votes: map[string]Vote{}}
	f.record(p, at, FlowCommand{Kind: "submit"}, plan[0].ID)
	return clone(f)
}
func (f *Flow) record(p Principal, at time.Time, c FlowCommand, stage string) {
	f.History = append(f.History, FlowEntry{Activity: Activity{at, p.ID, c.Kind, c.Target, c.Reason, c.File}, Version: f.Workflow.Version, Group: c.Group, Stage: stage})
	f.Revision++
}
func (f Flow) allowed(p Principal, revision int, at time.Time) bool {
	return p.Tenant != "" && p.Tenant == f.Tenant && p.ID != "" && !p.Automated && revision == f.Revision && len(f.History) == revision && revision > 0 && !at.Before(f.History[revision-1].At) && f.Stage >= 0 && f.Stage < len(f.Plan)
}
func (f *Flow) Migrate(p Principal, revision int, at time.Time, next Workflow, reason string) error {
	if !f.allowed(p, revision, at) || !p.allows(f.Tenant, "flow:manage") || p.ID == f.Maker || f.Workflow.Name != next.Name || next.Version <= f.Workflow.Version || strings.TrimSpace(reason) == "" || f.Status != "active" {
		return errFlow
	}
	plan, err := next.Simulate(f.Facts)
	// Do not invalidate completed decisions or change the active quorum.
	if err != nil || len(plan) <= f.Stage || !reflect.DeepEqual(plan[:f.Stage+1], f.Plan[:f.Stage+1]) {
		return errFlow
	}
	w, err := clone(next)
	if err != nil {
		return err
	}
	f.Workflow, f.Plan = w, plan
	f.record(p, at, FlowCommand{Kind: "migrate", Reason: reason}, plan[f.Stage].ID)
	return nil
}
func (f *Flow) Apply(p Principal, d Directory, revision int, at time.Time, c FlowCommand, files FileAccess) error {
	if !f.allowed(p, revision, at) || strings.TrimSpace(c.Reason) == "" || len(c.Reason) > 4096 || c.Kind != "attach" && c.File != "" {
		return errFlow
	}
	next, err := clone(*f)
	if err != nil {
		return err
	}
	stage := next.Plan[next.Stage]
	if err = next.transition(p, d, at, c, files, stage); err != nil {
		return err
	}
	next.record(p, at, c, stage.ID)
	*f = next
	return nil
}
func (f *Flow) transition(p Principal, d Directory, at time.Time, c FlowCommand, files FileAccess, s Stage) error {
	manager := p.ID != f.Maker && p.allows(f.Tenant, "flow:manage")
	maker := p.ID == f.Maker && p.allows(f.Tenant, "flow:submit")
	switch f.Status {
	case "suspended":
		if c.Kind != "resume" || !manager {
			return errFlow
		}
		f.Status = "active"
		return nil
	case "returned":
		if !maker {
			return errFlow
		}
		if c.Kind == "withdraw" {
			f.Status = "withdrawn"
			return nil
		}
		if c.Kind != "resubmit" {
			return errFlow
		}
		plan, err := f.Workflow.Simulate(c.Facts)
		if err != nil {
			return err
		}
		f.Facts, err = clone(c.Facts)
		if err != nil {
			return err
		}
		f.Plan, f.Stage, f.Votes, f.Status = plan, 0, map[string]Vote{}, "active"
		return nil
	case "active":
	default:
		return errFlow
	}
	switch c.Kind {
	case "suspend", "cancel":
		if !manager {
			return errFlow
		}
		if c.Kind == "suspend" {
			f.Status = "suspended"
		} else {
			f.Status = "cancelled"
		}
		return nil
	case "withdraw":
		if !maker {
			return errFlow
		}
		f.Status = "withdrawn"
		return nil
	}
	i := slices.IndexFunc(s.Groups, func(g ReviewGroup) bool { return g.ID == c.Group })
	if i < 0 {
		return errFlow
	}
	g := s.Groups[i]
	v := f.Votes[g.ID]
	if len(v.Approvals) >= g.Quorum {
		return errFlow
	}
	eligible := func(id string) bool {
		if !d.eligible(f.Tenant, id, g.Role, g.Department, f.Maker, g.Permission, at) {
			return false
		}
		for _, vote := range f.Votes {
			if slices.Contains(vote.Approvals, id) || slices.Contains(vote.Represented, id) {
				return false
			}
		}
		return true
	}
	holder := v.Assignee
	if v.Delegate != "" && at.Before(v.Expires) {
		if !eligible(v.Assignee) && c.Kind != "assign" && c.Kind != "escalate" {
			return errFlow
		}
		holder = v.Delegate
	}
	switch c.Kind {
	case "assign", "escalate":
		if !manager || !eligible(c.Target) {
			return errFlow
		}
		v.Assignee, v.Delegate, v.Expires = c.Target, "", time.Time{}
	case "remind":
		if !manager || holder == "" || c.Target != holder {
			return errFlow
		}
	default:
		if !p.allows(f.Tenant, g.Permission) || !eligible(p.ID) || holder != "" && p.ID != holder {
			return errFlow
		}
		switch c.Kind {
		case "claim":
			if holder != "" {
				return errFlow
			}
			v.Assignee = p.ID
		case "delegate":
			if v.Assignee != p.ID || !c.Until.After(at) || c.Target == p.ID || !eligible(c.Target) {
				return errFlow
			}
			v.Delegate, v.Expires = c.Target, c.Until
		case "comment":
		case "attach":
			if files == nil || c.File == "" || !files(p, f.ID, c.File) || slices.Contains(f.Files, c.File) {
				return errFlow
			}
			f.Files = append(f.Files, c.File)
		case "reject":
			f.Status = "rejected"
		case "return":
			f.Status = "returned"
		case "approve":
			if v.Assignee != "" && v.Assignee != p.ID {
				v.Represented = append(v.Represented, v.Assignee)
			}
			v = Vote{Approvals: append(v.Approvals, p.ID), Represented: v.Represented}
		default:
			return errFlow
		}
	}
	f.Votes[g.ID] = v
	for _, group := range s.Groups {
		if len(f.Votes[group.ID].Approvals) < group.Quorum {
			return nil
		}
	}
	f.Stage++
	f.Votes = map[string]Vote{}
	if f.Stage == len(f.Plan) {
		f.Status = "approved"
	}
	return nil
}

// FlowStore is an in-memory test adapter. Production commands must load a
// private Flow and atomically persist it with an expected revision and audit.
type FlowStore struct {
	mu    sync.Mutex
	items map[[2]string]Flow
}

func (s *FlowStore) Insert(f Flow) error {
	item, err := clone(f)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.items == nil {
		s.items = map[[2]string]Flow{}
	}
	key := [2]string{f.Tenant, f.ID}
	if f.ID == "" || s.items[key].ID != "" || f.Revision != 1 {
		return errFlow
	}
	s.items[key] = item
	return nil
}
func (s *FlowStore) Command(p Principal, d Directory, id string, revision int, at time.Time, c FlowCommand, files FileAccess) (Flow, error) {
	key := [2]string{p.Tenant, id}
	s.mu.Lock()
	f := s.items[key]
	s.mu.Unlock()
	if err := f.Apply(p, d, revision, at, c, files); err != nil {
		return Flow{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.items[key].Revision != revision {
		return Flow{}, errFlow
	}
	s.items[key] = f
	return clone(f)
}
