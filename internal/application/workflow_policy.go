package application

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// The receipt identifies the last completed change, even after subsequent
// edits. It is a reference, never an authorization credential.
type transitionReceipt struct {
	ID               string               `json:"id"`
	Status           string               `json:"status"`
	Revision         int                  `json:"revision"`
	At               time.Time            `json:"at"`
	Decision         schema.DecisionKind  `json:"decision,omitempty"`
	AuditEvent       schema.WorkflowEvent `json:"auditEvent,omitempty"`
	From             string               `json:"from,omitempty"`
	Reference        string               `json:"reference,omitempty"`
	PreviousID       string               `json:"previousId,omitempty"`
	DecidedBy        string               `json:"decidedBy,omitempty"`
	PolicyVersion    int                  `json:"policyVersion,omitempty"`
	Operation        *recoveryOperation   `json:"operation,omitempty"`
	FailureReference string               `json:"failureReference,omitempty"`
}

// A recovery receipt names only the completed operation on this record.
// By is the same record-scoped pseudonym used for decision separation.
type recoveryOperation struct {
	ID        string `json:"id"`
	From      string `json:"from"`
	By        string `json:"by"`
	Reference string `json:"reference"`
}

// ExtensionEnd uses the original state entry. Additional votes, edits and
// notices never restart that clock or extend delegated assignments.
func (m Module) ExtensionEnd(start time.Time, g schema.WorkflowGuard) time.Time {
	return m.WorkflowPolicy.Calendar.Deadline(start, g.WithinMinutes+int(g.EscalationMinutes))
}

// RecoveryOrigin is the sole local status a compensation may restore.
func (m Module) RecoveryOrigin() string {
	if m.WorkflowPolicy != nil {
		for _, g := range m.WorkflowPolicy.Guards {
			if g.Decision == "perform" {
				return g.From
			}
		}
	}
	return ""
}

func (s policyHistory) allowRecovery(g schema.WorkflowGuard, user, origin string) error {
	if s.Pending != nil || origin == "" {
		return ErrConflict
	}
	if g.Decision == "perform" {
		return nil
	}
	r := s.Receipt
	if r == nil || r.Status != g.From || r.ID == "" || r.DecidedBy == "" || r.Reference == "" || r.PolicyVersion != s.Version {
		return ErrConflict
	}
	if r.DecidedBy == user {
		return forbidden
	}
	switch g.Decision {
	case "reportFailure":
		if r.Decision == "perform" && r.From == origin {
			return nil
		}
	case "compensate":
		op := r.Operation
		if r.Decision == "reportFailure" && g.To == origin && op != nil && op.From == origin &&
			op.Reference != "" && op.ID != "" && op.ID == r.PreviousID && op.By != "" && op.By != r.DecidedBy {
			if op.By == user {
				return forbidden
			}
			return nil
		}
	}
	return ErrConflict
}

// An opt-in lifecycle edge uses the live, versioned, single-record writer.
// It carries no authority to vote, assign anyone or select a different edge.
func (m Module) LifecycleDecision(from, to string) bool {
	return m.WorkflowPolicy != nil && slices.ContainsFunc(m.WorkflowPolicy.Guards, func(g schema.WorkflowGuard) bool {
		return g.From == from && g.To == to && g.Decision != ""
	})
}

func (s policyHistory) allowDecision(g schema.WorkflowGuard, user, creator string, independent bool) error {
	if s.Pending != nil {
		if slices.ContainsFunc(s.Pending.Votes, func(v workflowVote) bool { return v.Actor == user }) ||
			s.Pending.Claims != nil && slices.Contains(s.Pending.Claims.Coordinators, user) {
			return forbidden
		}
	}
	if g.Decision == "withdraw" || g.Decision == "resubmit" {
		if creator == "" || user != creator {
			return forbidden
		}
	} else if !independent {
		return forbidden
	}
	if g.Decision == "resubmit" || g.Decision == "reopen" {
		r := s.Receipt
		if r == nil || r.ID == "" || r.Status != g.From || s.Pending != nil {
			return ErrConflict
		}
		if g.Decision == "resubmit" && (r.From != g.To || r.Decision != "reject" && r.Decision != "withdraw") {
			return ErrConflict
		}
		if g.Decision == "reopen" && r.DecidedBy == user {
			return forbidden
		}
	}
	return nil
}

type policyHistory struct {
	Receipt       *transitionReceipt `json:"receipt,omitempty"`
	ArchiveStatus string             `json:"archiveStatus,omitempty"`
	Version       int                `json:"version"`
	Fingerprint   string             `json:"fingerprint"`
	EnteredAt     time.Time          `json:"enteredAt"`
	Release       string             `json:"release,omitempty"`
	Pending       *workflowReview    `json:"pending,omitempty"`
	MigratedFrom  *int               `json:"migratedFrom,omitempty"`
}
type workflowReview struct {
	To     string         `json:"to"`
	Editor string         `json:"editor"`
	Votes  []workflowVote `json:"votes"`
	Claims *reviewClaims  `json:"claims,omitempty"`
}
type workflowVote struct {
	Actor string `json:"actor"`
	Group int    `json:"group"`
}

func workflowDigest(v any) string {
	raw, _ := json.Marshal(v)
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}

// Read the stored decision, never a caller-supplied or projected copy. Old
// records without a marker predate review tracking. A broken marker cannot
// establish that the review ended.
func storedWorkflow(previous Record) (policyHistory, error) {
	meta, _ := previous["metadata"].(Record)
	marker, ok := meta["workflow"]
	if !ok {
		return policyHistory{EnteredAt: instant(previous, "lastModifiedAt")}, nil
	}
	var prior policyHistory
	raw, err := json.Marshal(marker)
	if err != nil || json.Unmarshal(raw, &prior) != nil || prior.Version < 1 || prior.Fingerprint == "" || prior.EnteredAt.IsZero() {
		return policyHistory{}, ErrConflict
	}
	return prior, nil
}

// A reviewer can represent just one group on a given decision. Parallel
// reviews can arrive in any order. Sequential ones use declaration order.
func (s *policyHistory) vote(g schema.WorkflowGuard, actor, editor string, grants []string) error {
	if s.Pending == nil {
		s.Pending = &workflowReview{To: g.To, Editor: editor}
	}
	if s.Pending.To != g.To {
		return ErrConflict
	}
	counts := make([]int, len(g.Reviewers))
	for _, v := range s.Pending.Votes {
		if v.Actor == actor {
			return forbidden
		}
		if v.Actor == "" || v.Group < 0 || v.Group >= len(counts) {
			return ErrConflict
		}
		counts[v.Group]++
	}
	selected, needed := -1, 0
	for i, group := range g.Reviewers {
		needed += group.Count
		if counts[i] > group.Count {
			return ErrConflict
		}
		if selected < 0 && counts[i] < group.Count && (!g.Parallel || slices.Contains(grants, group.Permission)) {
			selected = i
		}
	}
	if selected < 0 || !slices.Contains(grants, g.Reviewers[selected].Permission) {
		return forbidden
	}
	s.Pending.Votes = append(s.Pending.Votes, workflowVote{Actor: actor, Group: selected})
	if len(s.Pending.Votes) == needed {
		s.Pending = nil
	}
	return nil
}

// Evaluate the merged state inside the existing record transaction, before
// numbering and persistence. A partial review must not release a reservation
// or emit a status change. Historical requirements do not change implicitly.
func (a Service) enforceWorkflow(m Module, previous, row, actor, input Record, action, reason, stamp string, tx Reader, commands ...reviewCommand) (string, error) {
	var command reviewCommand
	if len(commands) == 1 {
		command = commands[0]
	}
	policy := m.WorkflowPolicy
	if policy == nil {
		return "", nil
	}
	now, err := time.Parse(time.RFC3339Nano, stamp)
	if err != nil {
		return "", err
	}
	now = now.UTC().Truncate(time.Millisecond)
	key := func(who Record) string {
		id := text(who, "userId")
		if strings.TrimSpace(id) == "" {
			return ""
		}
		return workflowDigest([]string{text(row, m.ID), id})
	}
	user := key(actor)
	maker, _ := previous["createdBy"].(Record)
	editor, _ := previous["lastModifiedBy"].(Record)
	creator, last := key(maker), key(editor)
	if user == "" {
		return "", forbidden
	}
	permit := func(grant string) bool { return slices.Contains(a.grants, grant) }
	// Only a trusted human claim or an explicit issuer attestation suffices.
	// Wildcards and service principals cannot represent a human reviewer.
	human := actor["principalType"] == "human" || actor["principalType"] == nil && permit("workflow:human")
	independent := human && creator != "" && last != "" && creator != user && last != user
	from, to := text(previous, "status"), text(row, "status")
	moved := previous != nil && from != to
	state := policyHistory{Version: policy.Version, Fingerprint: workflowDigest(policy), EnteredAt: now}
	var event string
	if previous != nil {
		prior, err := storedWorkflow(previous)
		if err != nil {
			return "", err
		}
		if prior.EnteredAt.IsZero() || now.Before(prior.EnteredAt.Truncate(time.Millisecond)) {
			return "", ErrConflict
		}
		if m.Schedule != nil && m.Schedule.ExpireFrom != "" && moved &&
			(action != "changeStatus" || from != string(m.Schedule.ExpireFrom) || to != "expired" ||
				prior.Pending != nil || reason != "Scheduled expiry" || !a.permitsExpiry(tx, m, previous, actor)) {
			return "", forbidden
		}
		if prior.Version != state.Version || prior.Fingerprint != state.Fingerprint {
			if prior.Receipt != nil && prior.Receipt.Decision == "reportFailure" {
				return "", ErrConflict
			}
			if policy.MigrateFrom == nil || *policy.MigrateFrom != prior.Version || prior.Pending != nil || moved || action != "changeStatus" || strings.TrimSpace(reason) == "" {
				return "", ErrConflict
			}
			if !independent || !permit("workflow:migrate") || (m.HasReviewerClaims() || m.HasLifecycleDecisions()) && !a.liveSession {
				return "", forbidden
			}
			state.MigratedFrom = policy.MigrateFrom
			event = m.Prefix + "_WORKFLOW_MIGRATED"
		} else if !moved && action == "changeStatus" {
			return "", rule("The record is already in this status.")
		}
		state.Receipt = prior.Receipt
		state.EnteredAt, state.Pending = prior.EnteredAt, prior.Pending
		if m.HasLifecycleDecisions() && action == "archive" {
			// Save the pre-archive status even when the entity has a separate
			// archived status. Restoring may never submit or reopen it.
			state.ArchiveStatus = from
		}
		if p := m.Release; p != nil {
			if to == p.Granted && p.Delegation != nil {
				if !a.delegation.permits(m.Key, action, text(row, m.ID), text(actor, "userId"), p.Delegation.Purpose, now) || !permit("purpose:"+p.Delegation.Purpose) {
					return "", forbidden
				}
			}
			if from == p.Approval || from == p.Granted {
				if !moved || prior.Release == "" || prior.Release != releaseDigest(m, previous) || releaseDigest(m, row) != prior.Release {
					return "", forbidden
				}
			}
			if to == p.Approval || to == p.Granted {
				if !moved || !independent || fileKey(row[p.Field]) == "" || fileKey(previous[p.Field]) != fileKey(row[p.Field]) || to == p.Granted && from != p.Approval {
					return "", forbidden
				}
				if documentHeld(tx, m.Key, text(row, m.ID)) || !a.verifiedDocument(m, row, now) {
					return "", forbidden
				}
				state.Release = releaseDigest(m, row)
			}
		}
		if state.Pending != nil {
			// The synthetic archived status is not a workflow decision.
			if !moved || action == "archive" || action == "restore" {
				return "", ErrConflict
			}
			independent = independent && state.Pending.Editor != "" && state.Pending.Editor != user
		}
	}
	facts := row
	if policy.UsesContext() {
		facts = workflowFacts(row, previous, actor, input, action)
	}
	checkRule := func(r schema.WorkflowRule) error {
		if err := a.bindRelatedStatus(tx, m, actor, facts, r.Condition); err != nil {
			return err
		}
		passed, path := m.EvaluateRulePath(r, facts, now)
		if !passed {
			issue := Problem{Code: "BUSINESS_RULE_ERROR", Message: "Rule " + r.ID + " did not pass."}
			// Report only a single, public input. Effective dates and grouped
			// conditions have no unique correction target.
			key := strings.TrimPrefix(r.Condition.Field, "@input.")
			if path != "inactive" && key != "" && !strings.HasPrefix(key, "@") {
				if f, ok := m.Fields[key]; ok && f.Public() && f.ReadPermission == "" && f.WritePermission == "" && f.Mask == "" {
					issue.Field = key
				}
			}
			return issue
		}
		return nil
	}
	for _, r := range policy.Rules {
		if r.OnWrite {
			if err := checkRule(r); err != nil {
				return "", err
			}
		}
	}
	if moved && !(m.HasLifecycleDecisions() && (action == "archive" || action == "restore")) {
		var reviewing bool
		var decision schema.DecisionKind
		var label schema.WorkflowEvent
		for _, g := range policy.Guards {
			if g.From != from || g.To != to {
				continue
			}
			if g.Permission != "" && !permit(g.Permission) || g.Role != "" && !permit("role:"+g.Role) || (g.Independent || len(g.Reviewers) > 0) && !independent {
				return "", forbidden
			}
			if g.Reason && strings.TrimSpace(reason) == "" {
				return "", rule("Enter a reason for the decision.")
			}
			if g.Decision != "" {
				if action != "changeStatus" || !a.liveSession || !human || command.action != "" || g.Permission == "" {
					return "", forbidden
				}
				if !command.reviewed {
					return "", ErrConflict
				}
				if !caseReference.MatchString(strings.TrimSpace(reason)) {
					return "", invalidField("reason", "Enter a case reference of 3 to 80 characters.")
				}
				if err := state.allowDecision(g, user, creator, independent); err != nil {
					return "", err
				}
				switch g.Decision {
				case "perform", "reportFailure", "compensate":
					if err := state.allowRecovery(g, user, m.RecoveryOrigin()); err != nil {
						return "", err
					}
				}
				decision = g.Decision
				label = g.AuditEvent
			}
			for _, field := range slices.Concat(g.Required, []string{g.Evidence, g.Signature}) {
				if field != "" && !schema.PresentFact(row[field]) {
					return "", Problem{Code: "BUSINESS_RULE_ERROR", Message: "Complete " + field + " before this transition.", Field: field}
				}
			}
			if g.Rule != "" {
				index := slices.IndexFunc(policy.Rules, func(r schema.WorkflowRule) bool { return r.ID == g.Rule })
				if index < 0 {
					return "", rule("Rule " + g.Rule + " did not pass.")
				}
				if err := checkRule(policy.Rules[index]); err != nil {
					return "", err
				}
			}
			// The extra grant only covers this condition. Every other
			// permission, evidence and approval requirement still applies.
			if g.UnlessRule != "" || g.ExtraPermission != "" {
				index := slices.IndexFunc(policy.Rules, func(r schema.WorkflowRule) bool { return r.ID == g.UnlessRule })
				if index < 0 || g.ExtraPermission == "" {
					return "", forbidden
				}
				condition := policy.Rules[index]
				if err := a.bindRelatedStatus(tx, m, actor, facts, condition.Condition); err != nil {
					return "", err
				}
				if passed, _ := m.EvaluateRulePath(condition, facts, now); !passed && !permit(g.ExtraPermission) {
					return "", forbidden
				}
			}
			if g.AfterMinutes > 0 && now.Before(policy.Calendar.Deadline(state.EnteredAt, g.AfterMinutes)) {
				return "", rule("The waiting period has not ended.")
			}
			if g.WithinMinutes > 0 && now.After(policy.Calendar.Deadline(state.EnteredAt, g.WithinMinutes)) {
				if g.Escalation == "" {
					return "", rule("The deadline has passed.")
				}
				if !permit(g.Escalation) {
					return "", forbidden
				}
				if g.EscalationMinutes != 0 && now.After(m.ExtensionEnd(state.EnteredAt, g)) {
					return "", rule("The late review extension has ended.")
				}
			}
			if len(g.Reviewers) > 0 {
				if action != "changeStatus" {
					return "", rule("Use the status endpoint for reviews.")
				}
				if g.ClaimMinutes > 0 {
					if !a.liveSession {
						return "", forbidden
					}
					if !command.reviewed {
						return "", ErrConflict
					}
					var deadline time.Time
					if g.DelegateMinutes > 0 && g.WithinMinutes > 0 {
						deadline = policy.Calendar.Deadline(state.EnteredAt, g.WithinMinutes)
					}
					suffix, err := state.routeClaim(g, user, last, a.grants, command.action, reason, now, deadline)
					if err != nil {
						return "", err
					}
					if command.action != "" {
						event = m.Prefix + "_" + suffix
					}
				}
				if command.action == "" {
					if err := state.vote(g, user, last, a.grants); err != nil {
						return "", err
					}
					event = m.Prefix + "_WORKFLOW_REVIEWED"
				}
				reviewing = state.Pending != nil
				if !reviewing {
					event = ""
				}
			}
			break
		}
		if reviewing {
			row["status"] = from
		} else {
			state.Pending = nil
			state.EnteredAt = now
			rev := revision(previous["version"]) + 1
			prior := state.Receipt
			state.Receipt = &transitionReceipt{
				ID:     workflowDigest([]any{m.Key, text(row, m.ID), rev, from, to, policy.Version}),
				Status: to, Revision: rev, At: now,
			}
			if decision != "" {
				state.Receipt.Decision, state.Receipt.From = decision, from
				state.Receipt.AuditEvent = label
				state.Receipt.Reference, state.Receipt.DecidedBy = strings.TrimSpace(reason), user
				if prior != nil {
					state.Receipt.PreviousID = prior.ID
				}
				switch decision {
				case "perform":
					state.Receipt.PolicyVersion = policy.Version
				case "reportFailure":
					state.Receipt.PolicyVersion = policy.Version
					state.Receipt.Operation = &recoveryOperation{ID: prior.ID, From: prior.From, By: prior.DecidedBy, Reference: prior.Reference}
				case "compensate":
					state.Receipt.PolicyVersion = policy.Version
					state.Receipt.Operation = prior.Operation
					state.Receipt.FailureReference = prior.Reference
				}
			}
		}
	}
	meta, _ := row["metadata"].(Record)
	if meta == nil {
		meta = Record{}
		row["metadata"] = meta
	}
	meta["workflow"] = state
	return event, nil
}
