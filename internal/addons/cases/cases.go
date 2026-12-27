// Package cases models an assignment-scoped chronology. Rehydrate the
// register from a trusted repository, never from a client-supplied snapshot.
package cases

import (
	"errors"
	"fmt"
	"slices"
	"time"
)

var ErrCase = errors.New("case operation denied")

type Actor struct{ Tenant, ID string }
type Event struct {
	Kind, Value string
	At          time.Time
}
type Entry struct {
	Event
	By string
}
type Case struct {
	Tenant, Number, Class, Assignee string
	Confidential, Closed            bool
	Timeline                        []Entry
	Custody                         map[string][]Entry
}

func Register(tenant string, sequence uint64, class, owner string, private bool) (*Case, error) {
	if tenant == "" || sequence == 0 || class == "" || owner == "" {
		return nil, ErrCase
	}
	return &Case{Tenant: tenant, Number: fmt.Sprintf("%s-%d", tenant, sequence), Class: class, Assignee: owner, Confidential: private, Custody: map[string][]Entry{}}, nil
}
func (c *Case) allowed(a Actor) bool {
	return c.Tenant != "" && a.Tenant == c.Tenant && a.ID != "" && a.ID == c.Assignee
}
func (c *Case) Record(a Actor, e Event) error {
	if !c.allowed(a) || e.At.IsZero() || e.Value == "" || c.Closed != (e.Kind == "reopen") {
		return ErrCase
	}
	if n := len(c.Timeline); n > 0 && e.At.Before(c.Timeline[n-1].At) {
		return ErrCase
	}
	item := Entry{e, a.ID}
	switch e.Kind {
	case "participant", "related", "task", "note", "hearing", "appointment", "decision", "corrective":
	case "assign":
		c.Assignee = e.Value
	case "evidence", "custody":
		if (e.Kind == "custody") != (len(c.Custody[e.Value]) > 0) {
			return ErrCase
		}
		c.Custody[e.Value] = append(c.Custody[e.Value], item)
	case "appeal", "close":
		if !slices.ContainsFunc(c.Timeline, func(entry Entry) bool { return entry.Kind == "decision" }) {
			return ErrCase
		}
		c.Closed = e.Kind == "close"
	case "reopen":
		c.Closed = false
	default:
		return ErrCase
	}
	c.Timeline = append(c.Timeline, item)
	return nil
}
func (c *Case) Report(a Actor) (Case, error) {
	if !c.allowed(a) {
		return Case{}, ErrCase
	}
	result := *c
	result.Timeline = slices.Clone(c.Timeline)
	result.Custody = map[string][]Entry{}
	for key, chain := range c.Custody {
		result.Custody[key] = slices.Clone(chain)
	}
	return result, nil
}
