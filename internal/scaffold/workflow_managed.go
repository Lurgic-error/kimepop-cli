package scaffold

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// This document is a local editing format, not a live authorization decision.
// All fields except transitions and workflowPolicy are read-only bindings.
type managedWorkflow struct {
	Format      string                 `json:"format"`
	Runtime     string                 `json:"runtime"`
	Service     string                 `json:"service"`
	Module      string                 `json:"module"`
	Revision    string                 `json:"revision"`
	Initial     string                 `json:"initial"`
	Statuses    []string               `json:"statuses"`
	Managed     []string               `json:"managed"`
	Owners      map[string][]string    `json:"owners"`
	Transitions map[string][]string    `json:"transitions"`
	Policy      *schema.WorkflowPolicy `json:"workflowPolicy"`
}

func workflowOptions(args, pos []string, o options) error {
	invalid := errors.New("use --managed with workflow show or check, or workflow set with exactly one of --dry-run and --approve DIGEST")
	if !o.managedWorkflow || !slices.Contains(args, "--managed") {
		return invalid
	}
	expected := len(pos) + 2
	switch {
	case pos[0] == "show" && len(pos) == 2, pos[0] == "check" && len(pos) == 4:
		if o.explicit["dry-run"] || o.explicit["approve"] {
			return invalid
		}
	case pos[0] == "set" && len(pos) == 3:
		switch {
		case o.dry && !o.explicit["approve"] && slices.Contains(args, "--dry-run"):
			expected++
		case !o.explicit["dry-run"] && len(o.approve) == 64 && slices.Contains(args, "--approve"):
			expected += 2
		default:
			return invalid
		}
	default:
		return invalid
	}
	if len(args) != expected {
		return invalid
	}
	return nil
}

func workflowEditable(m schema.Module) bool {
	if m.IAM || m.Domain == "iam" || m.Release != nil || m.LockPublished || m.SoftDelete || m.Schedule != nil || m.ExistingTable != nil {
		return false
	}
	for _, f := range m.Fields {
		if n := f.Numbering; n != nil && (n.ReserveUntil != "" || n.VoidOn != "") {
			return false
		}
	}
	return true
}

func workflowOwners(m schema.Module, to, from string) []string {
	names := []string{}
	for key, a := range m.CustomActions {
		if slices.Contains(a.To, to) && (from == "" || len(a.From) == 0 || slices.Contains(a.From, from)) {
			names = append(names, key)
		}
	}
	slices.Sort(names)
	return names
}

func (p project) workflowDocument(m schema.Module, file string, raw []byte) managedWorkflow {
	doc := managedWorkflow{
		Format: "kimepop.workflow.v1", Runtime: "go", Service: p.Name, Module: m.Key,
		Revision: fmt.Sprintf("%x", sha256.Sum256(append([]byte(p.root+"\x00"+file+"\x00"), raw...))),
		Initial:  m.InitialStatus, Statuses: m.Statuses, Managed: []string{}, Owners: map[string][]string{},
		Transitions: m.Transitions, Policy: m.WorkflowPolicy,
	}
	if doc.Initial == "" {
		doc.Initial = m.Statuses[0]
	}
	for _, status := range m.Statuses {
		if slices.Contains(m.ManagedStatuses, status) {
			doc.Managed = append(doc.Managed, status)
			if actions := workflowOwners(m, status, ""); len(actions) > 0 {
				doc.Owners[status] = actions
			}
		}
	}
	return doc
}

func workflowEdge(m schema.Module, from, to string) (object, error) {
	if !slices.Contains(m.Statuses, from) || !slices.Contains(m.Statuses, to) ||
		(from != to && m.Transitions != nil && !slices.Contains(m.Transitions[from], to)) {
		return nil, errors.New("transition absent")
	}
	version := 0
	var guard *schema.WorkflowGuard
	if policy := m.WorkflowPolicy; policy != nil {
		version = policy.Version
		for i, g := range policy.Guards {
			if g.From == from && g.To == to {
				guard = &policy.Guards[i]
				break
			}
		}
	}
	return object{
		"module": m.Key, "from": from, "to": to, "guard": guard, "policyVersion": version,
		"changeStatus": slices.Contains(m.Actions, "changeStatus") && !slices.Contains(m.ManagedStatuses, to),
		"actions":      workflowOwners(m, to, from), "runtimeAuthorizationRequired": true,
	}, nil
}

func workflowReachable(m schema.Module, doc managedWorkflow) map[string]bool {
	found := map[string]bool{doc.Initial: true}
	queue := []string{doc.Initial}
	for len(queue) > 0 {
		from := queue[0]
		queue = queue[1:]
		dest := doc.Statuses
		if doc.Transitions != nil {
			dest = doc.Transitions[from]
		}
		for _, to := range dest {
			if found[to] {
				continue
			}
			if slices.Contains(m.Actions, "changeStatus") && !slices.Contains(m.ManagedStatuses, to) ||
				len(workflowOwners(m, to, from)) > 0 {
				found[to] = true
				queue = append(queue, to)
			}
		}
	}
	return found
}

// Existing restrictions must remain intact. New requirements may narrow a
// guard, but changes to decisions, delegation or review order need source review.
func protectWorkflowPolicy(old, next *schema.WorkflowPolicy, graphChanged bool) error {
	if reflect.DeepEqual(old, next) && (old == nil || !graphChanged) {
		return nil
	}
	version := 0
	if old != nil {
		version = old.Version
	}
	if next == nil || next.Version <= version || next.MigrateFrom != nil && *next.MigrateFrom != version {
		return errors.New("increase the workflow policy version and use only the previous version for explicit migration")
	}
	if old == nil {
		return nil
	}
	blocked := errors.New("keep existing rules, guards, calendars, decisions and action ownership")
	if old.FinalStatuses != nil && !slices.Equal(old.FinalStatuses, next.FinalStatuses) {
		return blocked
	}
	if !reflect.DeepEqual(old.Calendar, next.Calendar) && (old.Calendar != nil || slices.ContainsFunc(old.Guards, func(g schema.WorkflowGuard) bool {
		return g.AfterMinutes != 0 || g.WithinMinutes != 0
	})) {
		return blocked
	}
	for _, rule := range old.Rules {
		if !slices.ContainsFunc(next.Rules, func(r schema.WorkflowRule) bool { return reflect.DeepEqual(r, rule) }) {
			return blocked
		}
	}
	for _, prior := range old.Guards {
		n := slices.IndexFunc(next.Guards, func(g schema.WorkflowGuard) bool { return prior.From == g.From && prior.To == g.To })
		if n < 0 {
			return blocked
		}
		g := next.Guards[n]
		if prior.Decision != g.Decision || prior.AuditEvent != g.AuditEvent || prior.Parallel != g.Parallel ||
			prior.DelegateMinutes != g.DelegateMinutes || prior.Escalation != g.Escalation || prior.EscalationMinutes != g.EscalationMinutes {
			return blocked
		}
		for _, key := range prior.Required {
			if !slices.Contains(g.Required, key) {
				return blocked
			}
		}
		prior.Required = g.Required
		// Compare all previously configured options, including any future
		// guard properties added to the canonical JSON representation.
		before, after := workflowObject(prior), workflowObject(g)
		for key, v := range before {
			if !reflect.DeepEqual(v, after[key]) {
				return blocked
			}
		}
	}
	return nil
}

func workflowObject(v any) object {
	data, _ := json.Marshal(v)
	var obj object
	_ = json.Unmarshal(data, &obj)
	return obj
}

func workflowProposal(m schema.Module, before managedWorkflow, raw []byte) (managedWorkflow, error) {
	invalid := errors.New("use an unambiguous workflow show --managed JSON document and valid policy settings")
	var after managedWorkflow
	var actual object
	if schema.CheckJSON(raw) != nil || json.Unmarshal(raw, &after) != nil || json.Unmarshal(raw, &actual) != nil ||
		!reflect.DeepEqual(actual, workflowObject(after)) {
		return after, invalid
	}
	scope := before
	scope.Transitions, scope.Policy = after.Transitions, after.Policy
	if !reflect.DeepEqual(scope, after) {
		return after, errors.New("workflow scope changed. Export the managed workflow again")
	}
	if after.Transitions == nil && before.Transitions != nil || after.Transitions != nil && len(after.Transitions) != len(before.Statuses) {
		return after, invalid
	}
	if after.Transitions != nil {
		for _, state := range before.Statuses {
			list := after.Transitions[state]
			if list == nil {
				return after, invalid
			}
			for i, to := range list {
				if !slices.Contains(before.Statuses, to) || slices.Contains(list[:i], to) ||
					to != state && before.Transitions != nil && !slices.Contains(before.Transitions[state], to) {
					return after, invalid
				}
			}
		}
	}
	graphChanged := !maps.EqualFunc(before.Transitions, after.Transitions, slices.Equal[[]string])
	if graphChanged {
		kept := workflowReachable(m, after)
		for state := range workflowReachable(m, before) {
			if !kept[state] {
				return after, errors.New("keep a path to every previously reachable state")
			}
		}
	}
	if err := protectWorkflowPolicy(before.Policy, after.Policy, graphChanged); err != nil {
		return after, err
	}
	return after, nil
}
