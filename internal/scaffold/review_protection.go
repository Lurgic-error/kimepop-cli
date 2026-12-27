package scaffold

import (
	"bytes"
	"errors"
	"os"
)

// Regenerating a module alone does not refresh its application runtime.
// Check both lifecycle paths only for projects using review quorums.
func (p project) checkReviewProtection() error {
	var context, related, final, delegation, decisions, recovery, events, extension bool
	for _, m := range p.modules {
		context = context || m.WorkflowPolicy.UsesContext()
		related = related || m.WorkflowPolicy.UsesRelatedStatus()
		final = final || m.WorkflowPolicy != nil && len(m.WorkflowPolicy.FinalStatuses) > 0
		delegation = delegation || m.HasReviewerDelegation()
		decisions = decisions || m.HasLifecycleDecisions()
		recovery = recovery || m.HasCompensation()
		events = events || m.HasWorkflowEvents()
		extension = extension || m.HasDeadlineExtension()
		if m.HasConditionalPermission() {
			if err := checkConditionalPermission(p.root); err != nil {
				return err
			}
		}
	}
	if extension {
		if err := checkDeadlineExtension(p.root); err != nil {
			return err
		}
	}
	if context || final {
		if err := checkWorkflowContext(p.root, context, related, final); err != nil {
			return err
		}
	}
	for _, m := range p.modules {
		if m.HasReviewerClaims() || m.HasLifecycleDecisions() {
			if err := checkReviewClaims(p.root, delegation, decisions, recovery, events); err != nil {
				return err
			}
			break
		}
	}
	for _, m := range p.modules {
		if m.WorkflowPolicy == nil {
			continue
		}
		for _, guard := range m.WorkflowPolicy.Guards {
			if len(guard.Reviewers) == 0 {
				continue
			}
			root, err := os.OpenRoot(p.root)
			if err != nil {
				return err
			}
			defer root.Close()
			for name, checks := range map[string]map[string][]string{
				"internal/application/write.go": {
					"write": {"prior, err := storedWorkflow(previous) if err != nil || prior.Pending != nil { return nil, ErrConflict }"},
				},
				"internal/application/workflow_policy.go": {
					"enforceWorkflow": {`!moved || action == "archive" || action == "restore"`},
				},
			} {
				upgrade := errors.New("run kimepop-go upgrade --dry-run and upgrade the runtime before generating review workflows")
				info, err := root.Lstat(name)
				if err != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
					return upgrade
				}
				body, err := root.ReadFile(name)
				// Newer runtimes also read the workflow when restoring a
				// decision. That read cannot stand in for the deletion guard.
				if name == "internal/application/write.go" && bytes.Contains(body, []byte("prior.ArchiveStatus")) {
					checks["write"] = append(checks["write"], "prior, err := storedWorkflow(previous) if err != nil || prior.ArchiveStatus ==")
				}
				if err != nil || !hasFieldChecks(body, checks) {
					return upgrade
				}
			}
			return nil
		}
	}
	return nil
}

func checkConditionalPermission(dir string) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	for file, checks := range map[string]map[string][]string{
		"internal/schema/workflow_policy.go":      {"HasConditionalPermission": {"g.ExtraPermission", "g.UnlessRule"}},
		"internal/application/workflow_policy.go": {"enforceWorkflow": {"!passed && !permit(g.ExtraPermission)", "condition := policy.Rules[index]"}},
	} {
		info, err := root.Lstat(file)
		if err == nil && info.Mode().IsRegular() && info.Size() <= 1<<20 {
			if data, err := root.ReadFile(file); err == nil && hasFieldChecks(data, checks) {
				continue
			}
		}
		return errors.New("upgrade the runtime before using conditional permissions")
	}
	return nil
}

func checkDeadlineExtension(dir string) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	upgrade := errors.New("run kimepop-go upgrade --dry-run and upgrade the runtime before enforcing deadline extensions")
	for name, checks := range map[string]map[string][]string{
		"internal/schema/workflow_policy.go": {"HasDeadlineExtension": {"g.EscalationMinutes != 0"}},
		"internal/application/workflow_policy.go": {
			"ExtensionEnd":    {"g.WithinMinutes+int(g.EscalationMinutes)"},
			"enforceWorkflow": {"now.After(m.ExtensionEnd(state.EnteredAt, g))"},
		},
	} {
		info, err := root.Lstat(name)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
			return upgrade
		}
		body, err := root.ReadFile(name)
		if err != nil || !hasFieldChecks(body, checks) {
			return upgrade
		}
	}
	return nil
}

// Claims require the parser, qualification and atomic vote checks together.
// An earlier sibling with a plain quorum cannot establish their presence.
func checkReviewClaims(dir string, delegation, decisions, recovery, events bool) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	upgrade := errors.New("run kimepop-go upgrade --dry-run and upgrade the runtime before enabling reviewer claims")
	files := map[string]map[string][]string{
		"internal/application/write.go": {
			"write": {"parseReviewCommand(m, previous, input)", `!m.Authorize(actor, "find", previous)`},
		},
		"internal/application/workflow_policy.go": {
			"enforceWorkflow": {"!a.liveSession", "!command.reviewed", "state.routeClaim("},
		},
		"internal/application/service.go": {
			"Execute": {"a.liveSession = req.LiveSession"},
		},
		"internal/core/http.go": {
			"execute": {"req.LiveSession = caller.liveSession"},
		},
		"internal/core/traffic.go": {
			"authenticate": {"checkedPrincipal(auth, r, nil, &live)", "liveSession: live"},
		},
		"internal/core/auth_http.go": {
			"checkedPrincipal": {"auth.SessionPrincipal(", "confirmIssuer(", `claims["kpSession"] == true`},
		},
		"internal/application/reviewer_claims.go": {
			"routeClaim": {`slices.Contains(grants, "workflow:assign")`, "slices.Contains(grants, grant)", "now.Before(c.Assignment.Until)"},
		},
		"internal/schema/workflow_policy.go": {
			"HasReviewerClaims": {"g.ClaimMinutes > 0"},
		},
	}
	if delegation {
		upgrade = errors.New("run kimepop-go upgrade --dry-run and upgrade the runtime before enabling review delegation")
		files["internal/schema/workflow_policy.go"]["HasReviewerDelegation"] = []string{"g.DelegateMinutes > 0"}
		files["internal/application/workflow_policy.go"]["enforceWorkflow"] = append(
			files["internal/application/workflow_policy.go"]["enforceWorkflow"], "g.DelegateMinutes > 0")
		claims := files["internal/application/reviewer_claims.go"]
		claims["ReviewerDelegation"] = []string{"g.DelegateMinutes > 0"}
		claims["routeClaim"] = append(claims["routeClaim"], `action == "approveDelegation"`, `action == "revokeDelegation"`)
		claims["offer"] = []string{"c.Request.Until, c.Assignment.Until, deadline"}
	}
	if decisions {
		upgrade = errors.New("run kimepop-go upgrade --dry-run and upgrade the runtime before enabling workflow decisions")
		files["internal/application/write.go"]["write"] = append(files["internal/application/write.go"]["write"], "m.LifecycleDecision(", "prior.ArchiveStatus")
		application := files["internal/application/workflow_policy.go"]
		application["enforceWorkflow"] = append(application["enforceWorkflow"], "state.allowDecision(", "!command.reviewed")
		application["allowDecision"] = []string{`g.Decision == "resubmit"`, `g.Decision == "reopen"`}
		application["LifecycleDecision"] = []string{`g.Decision != ""`}
		files["internal/schema/workflow_policy.go"]["HasLifecycleDecisions"] = []string{`g.Decision != ""`}
	}
	if recovery {
		upgrade = errors.New("run kimepop-go upgrade --dry-run and upgrade the runtime before enabling workflow compensation")
		application := files["internal/application/workflow_policy.go"]
		application["enforceWorkflow"] = append(application["enforceWorkflow"], "state.allowRecovery(", "m.RecoveryOrigin()")
		application["RecoveryOrigin"] = []string{`g.Decision == "perform"`}
		application["allowRecovery"] = []string{"r.PolicyVersion != s.Version", "op.ID == r.PreviousID", "op.By == user"}
		files["internal/schema/workflow_policy.go"]["ValidateWorkflow"] = []string{"m.validateRecovery()"}
	}
	if events {
		upgrade = errors.New("run kimepop-go upgrade --dry-run and upgrade the runtime before enabling workflow events")
		files["internal/application/audit.go"] = map[string][]string{
			"WorkflowEvent": {"g.AuditEvent"},
			"history":       {`req.Query.Get("workflowEvent")`, `entry["workflowReceipt"]`},
		}
		writer := files["internal/application/write.go"]
		writer["write"] = append(writer["write"], "m.WorkflowEvent(", "entry.AuditEvent != name")
		policy := files["internal/application/workflow_policy.go"]
		policy["enforceWorkflow"] = append(policy["enforceWorkflow"], "state.Receipt.AuditEvent = label")
		files["internal/schema/workflow_policy.go"]["HasWorkflowEvents"] = []string{`g.AuditEvent != ""`}
	}
	for name, checks := range files {
		info, err := root.Lstat(name)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
			return upgrade
		}
		body, err := root.ReadFile(name)
		if err != nil || !hasFieldChecks(body, checks) {
			return upgrade
		}
	}
	return nil
}

// Module-only regeneration must not silently run context rules against a
// runtime that only understands fields from the current request.
func checkWorkflowContext(dir string, context, related, final bool) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	upgrade := errors.New("run kimepop-go upgrade --dry-run and upgrade the runtime before using workflow context")
	markers := map[string]string{}
	if context {
		markers = map[string]string{
			"internal/application/workflow_context.go": "func workflowFacts(",
			"internal/application/workflow_policy.go":  "workflowFacts(row, previous, actor, input, action)",
			"internal/application/write.go":            "enforceWorkflow(m, previous, r, actor, input, action",
			"internal/schema/workflow_context.go":      "func (m Module) ruleFact(",
			"internal/schema/workflow_rules.go":        "m.ruleType(c.Field)",
		}
	}
	if final {
		upgrade = errors.New("run kimepop-go upgrade --dry-run and upgrade the runtime before declaring final statuses")
		markers["internal/schema/workflow_graph.go"] = "func (m Module) validateCompletion("
		markers["internal/schema/workflow_policy.go"] = "m.validateCompletion(p.FinalStatuses)"
	}
	if related {
		markers["internal/application/workflow_context.go"] = "func (a Service) bindRelatedStatus("
		markers["internal/application/workflow_policy.go"] = "a.bindRelatedStatus(tx, m, actor, facts, r.Condition)"
		markers["internal/schema/workflow_context.go"] = "func (m Module) RelatedStatusField("
	}
	for name, marker := range markers {
		info, err := root.Lstat(name)
		if err != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
			return upgrade
		}
		source, err := root.ReadFile(name)
		if err != nil || !bytes.Contains(source, []byte(marker)) {
			return upgrade
		}
	}
	return nil
}
