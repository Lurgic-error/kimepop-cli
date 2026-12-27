package process

import (
	"bytes"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"
)

// Principal is assembled from verified service identity and scoped grants.
// No request-body fields belong here. Protected decisions require a person.
type Principal struct {
	ID, Tenant                      string
	Permissions, Roles, Departments []string
	Automated                       bool
}

func (p Principal) allows(tenant, permission string) bool {
	return tenant != "" && p.Tenant == tenant && strings.TrimSpace(p.ID) != "" && permission != "" && slices.Contains(p.Permissions, permission)
}

type Interval struct{ From, Until time.Time }

func (i Interval) valid() bool {
	return !i.From.IsZero() && (i.Until.IsZero() || i.Until.After(i.From))
}
func (i Interval) Includes(t time.Time) bool {
	return i.valid() && !t.Before(i.From) && (i.Until.IsZero() || t.Before(i.Until))
}
func (i Interval) overlaps(j Interval) bool { return i.Includes(j.From) || j.Includes(i.From) }

type Revision[T any] struct {
	Number, Supersedes, Source                                   int
	Valid                                                        Interval
	Proposed, Recorded, Removed                                  time.Time
	Author, Reason, Reviewer, Decision, RemovedBy, RemovalReason string
	Accepted                                                     bool
	Value                                                        T
}

// History is a single-tenant aggregate. Load and commit with an expected
// revision. Rejections remain in the decision log. Zero retention means
// indefinite preservation.
type History[T any] struct {
	Tenant, Resource string
	Keep             time.Duration
	Pending          *Revision[T]
	Decisions        []Revision[T]
	Last             time.Time
}

var errHistory = errors.New("unauthorized or invalid history change")

func clone[T any](v T) (T, error) {
	var copy T
	data, err := json.Marshal(v)
	if err != nil {
		return copy, err
	}
	err = json.Unmarshal(data, &copy)
	return copy, err
}
func (h History[T]) can(p Principal, at time.Time, action string) bool {
	return h.Resource != "" && h.Keep >= 0 && p.allows(h.Tenant, h.Resource+":"+action) && !p.Automated && !at.IsZero() && !at.Before(h.Last)
}
func (h History[T]) get(number int) (Revision[T], bool) {
	if number <= 0 || number > len(h.Decisions) {
		return Revision[T]{}, false
	}
	r := h.Decisions[number-1]
	return r, r.Number == number && r.Accepted && r.Removed.IsZero()
}
func (h *History[T]) Propose(p Principal, at time.Time, valid Interval, value T, supersedes int, reason string) error {
	if h.Pending != nil || !valid.valid() || !h.can(p, at, "propose") || strings.TrimSpace(reason) == "" {
		return errHistory
	}
	// Only the latest accepted revision of an interval can be corrected.
	replaced := 0
	for _, r := range h.Decisions {
		if !r.Accepted || !r.Valid.overlaps(valid) {
			continue
		}
		if !valid.From.Equal(r.Valid.From) || !valid.Until.Equal(r.Valid.Until) || !r.Removed.IsZero() && r.Number == supersedes {
			return errHistory
		}
		replaced = r.Number
	}
	if replaced != supersedes {
		return errHistory
	}
	saved, err := clone(value)
	if err != nil {
		return err
	}
	h.Pending = &Revision[T]{Number: len(h.Decisions) + 1, Supersedes: supersedes, Valid: valid, Proposed: at, Author: p.ID, Reason: reason, Value: saved}
	h.Last = at
	return nil
}
func (h *History[T]) Review(p Principal, at time.Time, accept bool, reason string) error {
	if !h.can(p, at, "approve") || h.Pending == nil || h.Pending.Author == p.ID || strings.TrimSpace(reason) == "" {
		return errHistory
	}
	if accept && len(h.Decisions) > 0 {
		if _, restricted := any(h.Pending.Value).(interface{ requiresDependencies() }); restricted {
			return errHistory
		}
	}
	return h.recordDecision(p, at, accept, reason)
}
func (h *History[T]) recordDecision(p Principal, at time.Time, accept bool, reason string) error {
	r := *h.Pending
	r.Recorded, r.Accepted, r.Reviewer, r.Decision = at, accept, p.ID, reason
	h.Decisions = append(h.Decisions, r)
	h.Last = at
	h.Pending = nil
	return nil
}
func (h History[T]) At(business, asOf time.Time) (Revision[T], bool) {
	for _, r := range slices.Backward(h.Decisions) {
		if !r.Accepted || r.Recorded.After(asOf) || !r.Valid.Includes(business) {
			continue
		}
		if !r.Removed.IsZero() {
			break
		}
		result, err := clone(r)
		return result, err == nil
	}
	return Revision[T]{}, false
}

// AsOf receives an already authorized set of histories and additionally
// enforces the owning tenant boundary.
func AsOf[T any](rows map[string]History[T], tenant string, business, asOf time.Time) map[string]Revision[T] {
	out := map[string]Revision[T]{}
	for id, h := range rows {
		if tenant != "" && h.Tenant == tenant {
			if row, ok := h.At(business, asOf); ok {
				out[id] = row
			}
		}
	}
	return out
}
func (h *History[T]) Restore(p Principal, at time.Time, source, target int, reason string) error {
	old, ok := h.get(source)
	dest, exists := h.get(target)
	if !ok || !exists || source == target {
		return errHistory
	}
	if err := h.Propose(p, at, dest.Valid, old.Value, target, reason); err != nil {
		return err
	}
	h.Pending.Source = source
	return nil
}

// Compare returns changed top-level JSON properties, without their values.
func (h History[T]) Compare(left, right int) ([]string, error) {
	props := func(n int) (map[string]json.RawMessage, error) {
		r, ok := h.get(n)
		if !ok {
			return nil, errHistory
		}
		raw, err := json.Marshal(r.Value)
		if err != nil {
			return nil, err
		}
		var obj map[string]json.RawMessage
		if json.Unmarshal(raw, &obj) != nil || obj == nil {
			return nil, errHistory
		}
		return obj, nil
	}
	a, err := props(left)
	if err != nil {
		return nil, err
	}
	b, err := props(right)
	if err != nil {
		return nil, err
	}
	keys := maps.Clone(a)
	maps.Copy(keys, b)
	for k := range keys {
		if bytes.Equal(a[k], b[k]) {
			delete(keys, k)
		}
	}
	return slices.Sorted(maps.Keys(keys)), nil
}

// Redact clears one expired value. An owning service must additionally
// enforce legal holds, archive policies and retention of referenced copies.
func (h *History[T]) Redact(p Principal, at time.Time, number int, reason string) error {
	r, ok := h.get(number)
	if !ok || h.Pending != nil || !h.can(p, at, "retain") || strings.TrimSpace(reason) == "" || h.Keep <= 0 || r.Valid.Until.IsZero() || at.Before(r.Valid.Until.Add(h.Keep)) || at.Before(r.Recorded.Add(h.Keep)) {
		return errHistory
	}
	var zero T
	r.Value, r.Removed, r.RemovedBy, r.RemovalReason = zero, at, p.ID, reason
	h.Decisions[number-1] = r
	h.Last = at
	return nil
}
