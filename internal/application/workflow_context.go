package application

import (
	"errors"
	"maps"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Bind the command, principal and prior revision to an evaluation-only copy.
// An imported row or command body cannot supply a reserved fact directly.
func workflowFacts(row, previous, actor, input Record, action string) Record {
	facts := maps.Clone(row)
	for name := range facts {
		if strings.HasPrefix(name, "@") {
			delete(facts, name)
		}
	}
	facts["@command.action"] = action
	for _, key := range []string{"userId", "principalType", "organizationId"} {
		if v, ok := actor[key].(string); ok && v != "" {
			facts["@actor."+key] = v
		}
	}
	for key, value := range previous {
		facts["@previous."+key] = value
	}
	for key, value := range input {
		facts["@input."+key] = value
	}
	return facts
}

// Resolve only the active rule's dependencies. Authorization is checked
// against the target module's own scoped Find policy in the write transaction.
func (a Service) bindRelatedStatus(tx Reader, m Module, actor, facts Record, c schema.WorkflowCondition) error {
	for _, key := range []string{c.Field, c.CompareField, c.WithField} {
		if !strings.HasPrefix(key, "@related.") {
			continue
		}
		if _, ok := facts[key]; ok {
			continue
		}
		name, ok := m.RelatedStatusField(key)
		if !ok || tx == nil {
			return forbidden
		}
		if facts[name] == nil {
			continue
		}
		id, valid := facts[name].(string)
		if !valid || id == "" {
			return forbidden
		}
		module := m.Fields[name].To
		target, err := tx.Get(module, id)
		if err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
		if err != nil || target == nil || target["isArchived"] == true || !a.referenceDetail(actor, module, "status", target) {
			return forbidden
		}
		status, valid := target["status"].(string)
		if !valid || status == "" {
			return forbidden
		}
		facts[key] = status
	}
	if c.Not != nil {
		return a.bindRelatedStatus(tx, m, actor, facts, *c.Not)
	}
	for _, group := range [][]schema.WorkflowCondition{c.All, c.Any} {
		for _, child := range group {
			if err := a.bindRelatedStatus(tx, m, actor, facts, child); err != nil {
				return err
			}
		}
	}
	return nil
}
