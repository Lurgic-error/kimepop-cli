package application

import (
	"errors"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestClaimQueueRespectsOrderAndCoordinatorSeparation(t *testing.T) {
	g := schema.WorkflowGuard{From: "submitted", To: "approved", ClaimMinutes: 20, DelegateMinutes: 10,
		Reviewers: []schema.WorkflowReview{{Permission: "case:first", Count: 1}, {Permission: "case:second", Count: 1}}}
	m := Module{}
	m.WorkflowPolicy = &schema.WorkflowPolicy{Version: 1, Guards: []schema.WorkflowGuard{g}}
	previous := Record{"status": "submitted"}
	for _, bad := range []Record{
		{"reviewTask": Record{"action": "assign", "to": "approved", "actor": "peer"}},
		{"status": "approved", "reviewTask": Record{"action": "assign", "to": "approved"}},
		{"reviewTask": Record{"action": "other", "to": "approved"}, "reason": "ref-1"},
		{"reviewTask": Record{"action": "release", "to": "approved"}, "reason": " "},
	} {
		if _, err := parseReviewCommand(m, previous, bad); err == nil {
			t.Fatal("invalid task accepted")
		}
	}
	m.WorkflowPolicy.Guards[0].DelegateMinutes = 0
	if _, err := parseReviewCommand(m, previous, Record{"reviewTask": Record{"action": "delegate", "to": "approved"}, "reason": "ref-1"}); err == nil {
		t.Fatal("unconfigured delegation accepted")
	}
	for _, bad := range [][]workflowVote{{{Actor: "peer", Group: 1}}, {{Group: 0}}, {{Actor: "one"}, {Actor: "two", Group: 1}}} {
		r := workflowReview{Votes: bad}
		if _, err := r.nextClaimGrant(g, "other"); !errors.Is(err, ErrConflict) {
			t.Fatal("invalid or complete sequence gave a grant")
		}
	}
	var h policyHistory
	now := time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC)
	deadline := now.Add(8 * time.Minute)
	step := func(actor, grant, action, want string, expected error) {
		t.Helper()
		event, err := h.routeClaim(g, actor, "editor", []string{grant}, action, "ref-1", now, deadline)
		if !errors.Is(err, expected) || event != want {
			t.Fatalf("%s got %s %v, expected %s %v", action, event, err, want, expected)
		}
	}
	const route = "workflow:assign"
	const first = "case:first"
	step("a", first, "request", "REVIEW_REQUESTED", nil)
	step("a", first, "request", "", ErrConflict)
	step("manager", route, "decline", "REVIEW_DECLINED", nil)
	step("manager", route, "release", "", ErrConflict)
	step("a", first, "request", "REVIEW_REQUESTED", nil)
	step("manager", route, "assign", "REVIEW_ASSIGNED", nil)
	step("b", first, "request", "REVIEW_REQUESTED", nil)
	step("manager", route, "reassign", "REVIEW_REASSIGNED", nil)
	step("a", first, "", "", forbidden)
	step("manager", route, "release", "REVIEW_RELEASED", nil)
	step("manager", first, "request", "", forbidden)
	step("b", first, "request", "REVIEW_REQUESTED", nil)
	step("manager", route, "assign", "REVIEW_ASSIGNED", nil)
	step("a", first, "request", "REVIEW_REQUESTED", nil)
	step("b", first, "delegate", "REVIEW_DELEGATION_REQUESTED", nil)
	if !h.Pending.Claims.Delegation.Until.Equal(deadline) {
		t.Fatal("delegation exceeded workflow deadline")
	}
	step("manager", route, "approveDelegation", "REVIEW_DELEGATED", nil)
	step("manager", route, "approveDelegation", "", ErrConflict)
	step("b", first, "", "", forbidden)
	step("manager", route, "revokeDelegation", "REVIEW_DELEGATION_REVOKED", nil)
	step("a", first, "", "", forbidden)
	step("a", first, "request", "REVIEW_REQUESTED", nil)
	step("b", first, "delegate", "REVIEW_DELEGATION_REQUESTED", nil)
	step("manager", route, "approveDelegation", "REVIEW_DELEGATED", nil)
	now = deadline
	step("a", first, "", "", forbidden)
	if h.Pending.Claims.Delegation != nil || len(h.Pending.Votes) != 0 {
		t.Fatal("expired delegation or unearned vote retained")
	}
	h.Pending.Votes = []workflowVote{{Actor: "b", Group: 0}}
	step("b", "case:second", "request", "", forbidden)
	step("c", first, "request", "", forbidden)
	step("c", "case:second", "request", "REVIEW_REQUESTED", nil)
}
