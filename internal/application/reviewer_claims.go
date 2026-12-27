package application

import (
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// The client can choose an operation and a transition, never a subject,
// deadline, permission or group. All of those come from the current transaction.
type reviewCommand struct {
	action   string
	reviewed bool
}

type reviewClaim struct {
	Actor     string    `json:"actor"`
	Until     time.Time `json:"until"`
	Reference string    `json:"reference"`
}

// A delegation temporarily changes who can cast this one vote. It never
// replaces the original assignment, extends a deadline or issues a grant.
type reviewDelegation struct {
	reviewClaim
	Offered  string `json:"offered"`
	Approved string `json:"approved,omitempty"`
}

type reviewWithdrawal struct {
	Action    string    `json:"action"`
	At        time.Time `json:"at"`
	Reference string    `json:"reference"`
}

type reviewClaims struct {
	Request        *reviewClaim      `json:"request,omitempty"`
	Assignment     *reviewClaim      `json:"assignment,omitempty"`
	Delegation     *reviewDelegation `json:"delegation,omitempty"`
	LastDelegation *reviewWithdrawal `json:"lastDelegation,omitempty"`
	Coordinators   []string          `json:"coordinators"`
}

// ReviewerClaim also guards against copying a claims-enabled module to an
// older generated runtime that would otherwise ignore the new policy key.
func (m Module) ReviewerClaim(from, to string) bool {
	return m.WorkflowPolicy != nil && slices.ContainsFunc(m.WorkflowPolicy.Guards, func(g schema.WorkflowGuard) bool {
		return g.From == from && g.To == to && g.ClaimMinutes > 0
	})
}

// ReviewerDelegation is also a build-time requirement of generated modules
// using the opt-in feature. Older writers must not ignore another holder.
func (m Module) ReviewerDelegation(from, to string) bool {
	return m.WorkflowPolicy != nil && slices.ContainsFunc(m.WorkflowPolicy.Guards, func(g schema.WorkflowGuard) bool {
		return g.From == from && g.To == to && g.ClaimMinutes > 0 && g.DelegateMinutes > 0
	})
}

func parseReviewCommand(m Module, previous, input Record) (reviewCommand, error) {
	_, reviewed := input["version"]
	cmd := reviewCommand{reviewed: reviewed}
	raw, hasTask := input["reviewTask"]
	if !hasTask {
		return cmd, nil
	}
	task, ok := raw.(Record)
	_, vote := input["status"]
	action, to := text(task, "action"), text(task, "to")
	from := text(previous, "status")
	if !ok || vote || len(task) != 2 || !m.ReviewerClaim(from, to) {
		return cmd, bad("Choose a valid review task and omit status.")
	}
	switch action {
	case "request", "assign", "reassign", "decline", "release":
	case "delegate", "approveDelegation", "reclaim", "revokeDelegation":
		if !m.ReviewerDelegation(from, to) {
			return cmd, bad("This transition does not allow delegation.")
		}
	default:
		return cmd, bad("Choose a valid review task and omit status.")
	}
	if !caseReference.MatchString(strings.TrimSpace(text(input, "reason"))) {
		return cmd, invalidField("reason", "Enter a case reference of 3 to 80 characters.")
	}
	cmd.action = action
	delete(input, "reviewTask")
	input["status"] = to
	return cmd, nil
}

// Claims apply only to the next unfilled sequential slot. Reject any previous
// vote that does not correspond to the group's declared order.
func (r *workflowReview) nextClaimGrant(g schema.WorkflowGuard, actor string) (string, error) {
	offset := 0
	for i, group := range g.Reviewers {
		for range group.Count {
			if offset == len(r.Votes) {
				return group.Permission, nil
			}
			v := r.Votes[offset]
			if v.Group != i || v.Actor == "" {
				return "", ErrConflict
			}
			if v.Actor == actor {
				return "", forbidden
			}
			offset++
		}
	}
	return "", ErrConflict
}

func (c *reviewClaims) offer(limit schema.ReviewClaimLimit, reference string, now, deadline time.Time) (string, error) {
	if limit <= 0 || c.Delegation != nil || c.Request == nil || c.Request.Actor == "" ||
		c.Request.Actor == c.Assignment.Actor || slices.Contains(c.Coordinators, c.Request.Actor) {
		return "", ErrConflict
	}
	until := now.Add(time.Duration(limit) * time.Minute)
	for _, capAt := range []time.Time{c.Request.Until, c.Assignment.Until, deadline} {
		if !capAt.IsZero() && capAt.Before(until) {
			until = capAt
		}
	}
	if !now.Before(until) {
		return "", ErrConflict
	}
	c.Delegation = &reviewDelegation{reviewClaim: *c.Request, Offered: reference}
	c.Delegation.Until = until
	c.Request, c.LastDelegation = nil, nil
	return "REVIEW_DELEGATION_REQUESTED", nil
}

func (c *reviewClaims) withdraw(action, reference string, now time.Time) (string, error) {
	if c.Delegation == nil {
		return "", ErrConflict
	}
	c.LastDelegation = &reviewWithdrawal{Action: action, At: now, Reference: reference}
	c.Delegation = nil
	if action == "reclaim" {
		return "REVIEW_RECLAIMED", nil
	}
	return "REVIEW_DELEGATION_REVOKED", nil
}

// routeClaim runs after all ordinary guard checks. Only an assigned, still
// qualified human is allowed through to vote. Routing never records a vote.
func (s *policyHistory) routeClaim(g schema.WorkflowGuard, actor, editor string, grants []string, action, reference string, now, deadline time.Time) (string, error) {
	if s.Pending == nil {
		s.Pending = &workflowReview{To: g.To, Editor: editor, Votes: []workflowVote{}, Claims: &reviewClaims{Coordinators: []string{}}}
	}
	r := s.Pending
	c := r.Claims
	if r.To != g.To || g.Parallel || c == nil || c.Coordinators == nil || r.Votes == nil {
		return "", ErrConflict
	}
	grant, err := r.nextClaimGrant(g, actor)
	if err != nil {
		return "", err
	}
	if d := c.Delegation; d != nil {
		if g.DelegateMinutes <= 0 || c.Request != nil || c.Assignment == nil ||
			d.Actor == "" || d.Actor == c.Assignment.Actor || slices.Contains(c.Coordinators, d.Actor) ||
			!caseReference.MatchString(d.Offered) || !caseReference.MatchString(d.Reference) ||
			d.Approved != "" && !caseReference.MatchString(d.Approved) ||
			d.Until.IsZero() || d.Until.After(c.Assignment.Until) || !deadline.IsZero() && d.Until.After(deadline) {
			return "", ErrConflict
		}
		if !now.Before(d.Until) {
			c.Delegation = nil
		}
	}
	if c.Request != nil && !now.Before(c.Request.Until) {
		c.Request = nil
	}
	if c.Assignment != nil && !now.Before(c.Assignment.Until) {
		c.Assignment = nil
	}
	canRoute := slices.Contains(grants, "workflow:assign")
	routed := slices.Contains(c.Coordinators, actor)
	assigned := c.Assignment != nil && c.Assignment.Actor == actor
	if action == "" || action == "request" || action == "delegate" || action == "reclaim" {
		if canRoute || routed || !slices.Contains(grants, grant) {
			return "", forbidden
		}
		if action == "delegate" || action == "reclaim" {
			if !assigned {
				return "", forbidden
			}
			if action == "delegate" {
				return c.offer(g.DelegateMinutes, reference, now, deadline)
			}
			return c.withdraw(action, reference, now)
		}
		if action == "" {
			canVote := assigned
			if d := c.Delegation; d != nil && d.Approved != "" {
				canVote = actor == d.Actor
			}
			if !canVote {
				return "", forbidden
			}
			c.Assignment, c.Request, c.Delegation, c.LastDelegation = nil, nil, nil, nil
			return "", nil
		}
		if assigned || c.Request != nil || c.Delegation != nil {
			return "", ErrConflict
		}
		c.Request = &reviewClaim{Actor: actor, Until: now.Add(time.Duration(g.ClaimMinutes) * time.Minute), Reference: reference}
		return "REVIEW_REQUESTED", nil
	}
	if !canRoute || assigned || c.Request != nil && c.Request.Actor == actor || c.Delegation != nil && c.Delegation.Actor == actor {
		return "", forbidden
	}
	if !routed {
		if len(c.Coordinators) >= 128 {
			return "", ErrConflict
		}
		c.Coordinators = append(c.Coordinators, actor)
	}
	if d := c.Delegation; d != nil {
		if action == "approveDelegation" && d.Approved == "" {
			d.Approved = reference
			return "REVIEW_DELEGATED", nil
		}
		if action == "revokeDelegation" {
			return c.withdraw(action, reference, now)
		}
		return "", ErrConflict
	}
	switch action {
	case "assign", "reassign":
		if c.Request == nil || (action == "assign") != (c.Assignment == nil) {
			return "", ErrConflict
		}
		c.Assignment, c.Request = c.Request, nil
		if action == "assign" {
			return "REVIEW_ASSIGNED", nil
		}
		return "REVIEW_REASSIGNED", nil
	case "decline":
		if c.Request != nil {
			c.Request = nil
			return "REVIEW_DECLINED", nil
		}
	case "release":
		if c.Assignment != nil {
			c.Assignment = nil
			return "REVIEW_RELEASED", nil
		}
	}
	return "", ErrConflict
}
