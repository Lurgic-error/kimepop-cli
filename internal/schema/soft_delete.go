package schema

import (
	"slices"
	"strings"
)

// SupportsTrash limits reversible removal to ordinary business entities.
// Restoring a workflow or allocating a number can have additional effects.
func (m Module) SupportsTrash() bool {
	if !m.SoftDelete || m.IAM || m.Domain == "iam" || strings.Contains(m.Key, "/") ||
		slices.Contains(m.Statuses, "archived") || len(m.ManagedStatuses) > 0 ||
		len(m.CustomActions) > 0 || len(m.AccessRules) > 0 ||
		m.WorkflowPolicy != nil || m.Schedule != nil || m.Release != nil || m.RecordScope != "" ||
		m.ContextPolicy != nil || m.Portal != nil || m.ExistingTable != nil || m.Files ||
		m.PrivacySubject != "" || m.Storage != "" && m.Storage != "document" {
		return false
	}
	if len(m.Transitions) > 0 {
		for _, from := range m.Statuses {
			for _, to := range m.Statuses {
				if from != to && !slices.Contains(m.Transitions[from], to) {
					return false
				}
			}
		}
	}
	for _, op := range []string{"list", "find", "archive", "restore"} {
		if !slices.Contains(m.Actions, op) {
			return false
		}
	}
	for _, f := range m.Fields {
		if f.Numbering != nil || f.Parent || f.Type == "sequence" || f.Type == "file" ||
			f.Type == "image" || f.Type == "document" {
			return false
		}
	}
	return true
}
