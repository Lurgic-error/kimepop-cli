package process

import (
	"errors"
	"slices"
	"strings"
	"time"
)

// Amount uses integer minor units of a single currency. Zero Amount
// denotes a non-monetary decision. No currency conversion is implicit.
type Amount struct {
	Currency string
	Minor    int64
}

func (a Amount) valid() bool {
	if a.Currency == "" {
		return a.Minor == 0
	}
	if len(a.Currency) != 3 || a.Minor < 0 {
		return false
	}
	for _, c := range a.Currency {
		if c < 'A' || c > 'Z' {
			return false
		}
	}
	return true
}
func (a Amount) covers(value Amount) bool {
	return a.valid() && value.valid() && value.Currency == a.Currency && a.Minor >= value.Minor
}

type Office struct{ Kind, Name, Parent string }
type Position struct {
	Office, Role, ReportsTo string
	Permissions             []string
	Limit                   Amount
	ScopeBelow              bool
}
type Employee struct{ Active bool }
type Appointment struct {
	Person, Position string
	Valid            Interval
	Acting           bool
}
type Organization struct {
	Tenant      string
	Nodes       map[string]Office
	Positions   map[string]Position
	Employees   map[string]Employee
	Assignments []Appointment
}

var errStructure = errors.New("invalid organizational structure")

func acyclic[T any](items map[string]T, parent func(T) string) bool {
	done := map[string]bool{}
	for id := range items {
		if strings.TrimSpace(id) == "" {
			return false
		}
		chain := map[string]bool{}
		for current := id; current != "" && !done[current]; {
			node, ok := items[current]
			if !ok || chain[current] {
				return false
			}
			chain[current] = true
			current = parent(node)
		}
		for current := range chain {
			done[current] = true
		}
	}
	return true
}
func (o Organization) Validate() error {
	if o.Tenant == "" || len(o.Nodes) == 0 || !acyclic(o.Nodes, func(n Office) string { return n.Parent }) || !acyclic(o.Positions, func(p Position) string { return p.ReportsTo }) {
		return errStructure
	}
	for _, n := range o.Nodes {
		if strings.TrimSpace(n.Name) == "" || !slices.Contains([]string{"organization", "institution", "directorate", "department", "division", "unit", "branch", "regionalOffice", "costCentre"}, n.Kind) || n.Parent == "" && n.Kind != "organization" {
			return errStructure
		}
	}
	for _, p := range o.Positions {
		if _, ok := o.Nodes[p.Office]; !ok || p.Role == "" || !p.Limit.valid() {
			return errStructure
		}
	}
	for person := range o.Employees {
		if strings.TrimSpace(person) == "" {
			return errStructure
		}
	}
	type slot struct {
		position string
		acting   bool
	}
	assigned := map[slot][]Interval{}
	for _, a := range o.Assignments {
		if _, ok := o.Employees[a.Person]; !ok || !a.Valid.valid() || a.Acting && a.Valid.Until.IsZero() {
			return errStructure
		}
		if _, ok := o.Positions[a.Position]; !ok {
			return errStructure
		}
		k := slot{a.Position, a.Acting}
		assigned[k] = append(assigned[k], a.Valid)
	}
	for _, periods := range assigned {
		slices.SortFunc(periods, func(a, b Interval) int { return a.From.Compare(b.From) })
		for i := 1; i < len(periods); i++ {
			if periods[i-1].overlaps(periods[i]) {
				return errStructure
			}
		}
	}
	return nil
}
func (o Organization) Propose(h *History[Organization], p Principal, at time.Time, valid Interval, supersedes int, reason string) error {
	if h == nil || h.Tenant != o.Tenant || o.Validate() != nil {
		return errStructure
	}
	return h.Propose(p, at, valid, o, supersedes, reason)
}

// An acting appointment suspends the substantive holder. An inactive
// appointee leaves the position vacant until corrected by the owner.
func (o Organization) holders(at time.Time) map[string]string {
	current := map[string]string{}
	for _, acting := range []bool{false, true} {
		for _, a := range o.Assignments {
			if a.Acting != acting || !a.Valid.Includes(at) {
				continue
			}
			delete(current, a.Position)
			if o.Employees[a.Person].Active {
				current[a.Position] = a.Person
			}
		}
	}
	return current
}
func (o Organization) Supervisor(tenant, person string, at time.Time) (string, bool) {
	if tenant != o.Tenant || o.Validate() != nil {
		return "", false
	}
	holders := o.holders(at)
	result := ""
	for position, user := range holders {
		if user != person {
			continue
		}
		supervisor := holders[o.Positions[position].ReportsTo]
		if supervisor == "" || supervisor == person || result != "" && supervisor != result {
			return "", false
		}
		result = supervisor
	}
	return result, result != ""
}
func (o Organization) Reviewers(tenant, office, role, permission string, value Amount, at time.Time) []string {
	if tenant != o.Tenant || o.Validate() != nil || permission == "" {
		return nil
	}
	if _, ok := o.Nodes[office]; !ok {
		return nil
	}
	var people []string
	for position, person := range o.holders(at) {
		p := o.Positions[position]
		if role != "" && p.Role != role || !slices.Contains(p.Permissions, permission) || !p.Limit.covers(value) {
			continue
		}
		for id := office; id != ""; id = o.Nodes[id].Parent {
			if id == p.Office {
				people = append(people, person)
				break
			}
			if !p.ScopeBelow {
				break
			}
		}
	}
	slices.Sort(people)
	return slices.Compact(people)
}
func (o Organization) Authorized(p Principal, office, permission string, value Amount, at time.Time) bool {
	return !p.Automated && p.allows(o.Tenant, permission) && slices.Contains(o.Reviewers(p.Tenant, office, "", permission, value, at), p.ID)
}
