// Package integration coordinates service-owned state and versioned messages.
package integration

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"time"
)

var (
	ErrConflict = errors.New("process revision conflict")
	errState    = errors.New("invalid or unauthorized process change")
	name        = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
)

type Step struct {
	Do, Undo string
	Attempts int
	Timeout  time.Duration
}
type Operator struct {
	Tenant, User string
	Recover      bool
}
type Command struct {
	Tenant, Correlation, Cause, Key, Name string
	Attempt                               int
}
type Transition struct {
	At                   time.Time
	Command              Command
	Event, Actor, Reason string
	Success              bool
}
type Process struct {
	Tenant, ID, Status string
	Revision           int64
	Steps              []Step
	Index              int
	Undoing            bool
	Next               Command
	Deadline           time.Time
	History            []Transition
}

func Begin(tenant, id, cause string, steps []Step, now time.Time) (Process, error) {
	if !name.MatchString(tenant) || !name.MatchString(id) || !name.MatchString(cause) || now.IsZero() || len(steps) == 0 || len(steps) > 64 {
		return Process{}, errState
	}
	for _, s := range steps {
		if !name.MatchString(s.Do) || !name.MatchString(s.Undo) || s.Timeout <= 0 || s.Timeout > 7*24*time.Hour || s.Attempts < 1 || s.Attempts > 16 {
			return Process{}, errState
		}
	}
	p := Process{Tenant: tenant, ID: id, Steps: slices.Clone(steps), History: []Transition{{Event: cause, At: now}}}
	p.issue(now, cause)
	return p, nil
}
func (p *Process) issue(now time.Time, cause string) {
	p.Status = "active"
	s := p.Steps[p.Index]
	action := s.Do
	if p.Undoing {
		action = s.Undo
	}
	p.Next = Command{Tenant: p.Tenant, Correlation: p.ID, Cause: cause, Key: fmt.Sprintf("%s/%d/%t", p.ID, p.Index, p.Undoing), Name: action, Attempt: 1}
	p.Deadline = now.Add(s.Timeout)
}

// Pending is the durable intent. Publish after commit and deduplicate by
// tenant and key at the recipient, including after an ambiguous timeout.
func (p Process) Pending() Command {
	if p.Status != "active" {
		return Command{}
	}
	return p.Next
}
func (p Process) ordered(at time.Time) bool {
	return len(p.History) > 0 && len(p.History) < 4096 && !at.Before(p.History[len(p.History)-1].At)
}
func (p *Process) Receive(cmd Command, event string, success bool, now time.Time) error {
	return p.apply(cmd, event, success, now, "")
}
func (p *Process) apply(cmd Command, event string, success bool, now time.Time, actor string) error {
	if !name.MatchString(event) {
		return errState
	}
	for _, h := range p.History {
		if h.Event == event {
			if h.Command == cmd && h.Success == success && cmd.Key != "" {
				return nil
			}
			return ErrConflict
		}
	}
	if p.Status != "active" || cmd != p.Next || !p.ordered(now) {
		return errState
	}
	p.History = append(p.History, Transition{At: now, Command: cmd, Event: event, Success: success, Actor: actor})
	if !success {
		p.retry(now)
		return nil
	}
	if p.Undoing {
		p.Index--
	} else {
		p.Index++
	}
	p.advance(now, event)
	return nil
}
func (p *Process) advance(now time.Time, cause string) {
	if p.Index >= 0 && p.Index < len(p.Steps) {
		p.issue(now, cause)
		return
	}
	p.Next = Command{}
	p.Deadline = time.Time{}
	p.Status = "completed"
	if p.Undoing {
		p.Status = "cancelled"
	}
}
func (p *Process) retry(now time.Time) {
	s := p.Steps[p.Index]
	if p.Next.Attempt >= s.Attempts {
		p.Status = "intervention"
		return
	}
	p.Next.Attempt++
	p.Deadline = now.Add(s.Timeout)
}
func (p *Process) Tick(now time.Time) error {
	if p.Status != "active" || now.Before(p.Deadline) || !p.ordered(now) {
		return errState
	}
	p.History = append(p.History, Transition{At: now, Command: p.Next, Reason: "timeout"})
	p.retry(now)
	return nil
}
func (p Process) authorized(op Operator) bool {
	return op.Tenant == p.Tenant && op.User != "" && op.Recover
}
func (p *Process) Reconcile(op Operator, cmd Command, event string, success bool, now time.Time) error {
	if !p.authorized(op) {
		return errState
	}
	return p.apply(cmd, event, success, now, op.User)
}

// Cancel only after the operator confirms the unsuccessful step made no
// change. A failed compensation must be retried, never silently discarded.
func (p *Process) Resolve(op Operator, action, reason string, now time.Time) error {
	if !p.authorized(op) || p.Status != "intervention" || reason == "" || len(reason) > 256 || !p.ordered(now) || action != "retry" && (action != "cancel" || p.Undoing) {
		return errState
	}
	p.History = append(p.History, Transition{At: now, Command: p.Next, Actor: op.User, Reason: action + " " + reason})
	if action == "cancel" {
		p.Undoing = true
		p.Index--
		p.advance(now, p.Next.Cause)
	} else {
		p.Status = "active"
		p.Next.Attempt++
		p.Deadline = now.Add(p.Steps[p.Index].Timeout)
	}
	return nil
}
