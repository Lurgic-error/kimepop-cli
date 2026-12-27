package process

import (
	"errors"
	"slices"
	"strings"
	"time"
)

type ServiceLevel struct {
	Name                         string
	Version                      int
	Target, Grace, EscalateAfter time.Duration
}

// SLAState is a snapshot for storage in one owning service. Do not bind it
// or the trusted principal, permissions or clock to a client request.
type SLAState struct {
	ID                                      string
	Calendar                                Calendar
	Policy                                  ServiceLevel
	Started, Last, Due, PausedAt, Completed time.Time
	Elapsed, Extended, Requested            time.Duration
	Requester                               string
	Escalated, Breached                     bool
}
type SLACommand struct {
	Kind, Actor, Reason string
	Permissions         []string
	At                  time.Time
	By                  time.Duration
}
type SLAEvent struct {
	ID, Kind, Actor, Reason string
	At                      time.Time
	By                      time.Duration
}

var errSLA = errors.New("invalid service level or operation")

const maxBudget = 3660 * 24 * time.Hour

func (p ServiceLevel) Begin(id string, c Calendar, at time.Time) (SLAState, error) {
	if strings.TrimSpace(id) == "" || strings.TrimSpace(p.Name) == "" || p.Version <= 0 || p.Target <= 0 || p.Target > maxBudget || p.Grace < 0 || p.Grace > maxBudget-p.Target || p.EscalateAfter < 0 || p.EscalateAfter > p.Target {
		return SLAState{}, errSLA
	}
	due, err := c.Deadline(at, p.Target)
	if err != nil {
		return SLAState{}, err
	}
	return SLAState{ID: id, Calendar: c.clone(), Policy: p, Started: at, Last: at, Due: due}, nil
}

// Apply is pure. Persist the new state, audit and notification events with
// the same expected revision in one transaction. A failed call has no effects.
func (s SLAState) Apply(cmd SLACommand) (SLAState, []SLAEvent, error) {
	fail := func() (SLAState, []SLAEvent, error) { return s, nil, errSLA }
	if s.ID == "" || s.Last.IsZero() || !s.Completed.IsZero() || cmd.At.Before(s.Last) || strings.TrimSpace(cmd.Actor) == "" || !slices.Contains(cmd.Permissions, "sla:"+cmd.Kind) {
		return fail()
	}
	if cmd.Kind != "request" && cmd.By != 0 {
		return fail()
	}
	if cmd.Kind != "tick" && cmd.Kind != "complete" && strings.TrimSpace(cmd.Reason) == "" {
		return fail()
	}
	next := s
	next.Last = cmd.At
	var events []SLAEvent
	emit := func(kind string, by time.Duration) {
		events = append(events, SLAEvent{s.ID, "sla." + kind, cmd.Actor, cmd.Reason, cmd.At, by})
	}
	if s.PausedAt.IsZero() {
		delta, err := s.Calendar.WorkingTime(s.Last, cmd.At)
		if err != nil || delta > maxBudget-s.Elapsed {
			return fail()
		}
		next.Elapsed += delta
		if threshold := s.Policy.EscalateAfter; threshold > 0 && !s.Escalated && next.Elapsed >= threshold {
			next.Escalated = true
			emit("escalated", 0)
		}
		if !s.Breached && next.Elapsed > s.Policy.Target+s.Extended+s.Policy.Grace {
			next.Breached = true
			emit("breached", 0)
		}
	} else if cmd.Kind != "resume" && cmd.Kind != "tick" {
		return fail()
	}
	var by time.Duration
	switch cmd.Kind {
	case "tick":
		return next, events, nil
	case "pause":
		if next.Breached {
			return fail()
		}
		next.PausedAt = cmd.At
	case "resume":
		if s.PausedAt.IsZero() {
			return fail()
		}
		next.PausedAt = time.Time{}
	case "request":
		if cmd.By <= 0 || cmd.By > maxBudget-s.Policy.Target-s.Policy.Grace-s.Extended || s.Requester != "" || next.Breached {
			return fail()
		}
		next.Requester, next.Requested = cmd.Actor, cmd.By
		by = cmd.By
	case "extend", "deny":
		if s.Requester == "" || s.Requester == cmd.Actor || s.Requested <= 0 {
			return fail()
		}
		if cmd.Kind == "extend" {
			if next.Breached {
				return fail()
			}
			next.Extended += s.Requested
		}
		by = s.Requested
		next.Requester, next.Requested = "", 0
	case "complete":
		next.Completed = cmd.At
		next.Requester, next.Requested = "", 0
	default:
		return fail()
	}
	if cmd.Kind == "resume" || cmd.Kind == "extend" {
		if left := s.Policy.Target + next.Extended - next.Elapsed; left > 0 {
			due, err := s.Calendar.Deadline(cmd.At, left)
			if err != nil {
				return fail()
			}
			next.Due = due
		}
	}
	emit(cmd.Kind, by)
	return next, events, nil
}

type SLAReport struct{ Met, Breached, Pending, Paused int }

// Compliance reports the last recorded observations. Tick outstanding
// instances through the reporting instant first. Paused is a subset of pending.
func Compliance(states []SLAState) SLAReport {
	var r SLAReport
	for _, s := range states {
		switch {
		case s.Breached:
			r.Breached++
		case !s.Completed.IsZero():
			r.Met++
		default:
			r.Pending++
			if !s.PausedAt.IsZero() {
				r.Paused++
			}
		}
	}
	return r
}
