package schema

import (
	"fmt"
	"slices"
	"strings"
)

// ExistingTable describes a read-only projection owned by a service DBA.
// Only identifiers enter the definition. Expressions and connection strings
// are deliberately not part of the mapping contract.
type ExistingTable struct {
	Schema  string            `json:"schema"`
	Table   string            `json:"table"`
	ID      string            `json:"id"`
	Version string            `json:"version"`
	Columns map[string]string `json:"columns"`
}

func validExistingName(s string) bool {
	n := strings.ToLower(s)
	return len(s) <= 63 && sqlField.MatchString(s) && !strings.HasPrefix(n, "pg_") && !strings.HasPrefix(n, "kp_") && n != "information_schema"
}
func (m Module) validateExistingTable() error {
	t := m.ExistingTable
	if m.Storage != "" || m.Enterprise || m.IAM || m.Domain == "iam" || !sqlField.MatchString(m.Key) || !sqlField.MatchString(m.ID) ||
		len(m.Columns) != 0 || m.Partitions != 0 || m.MaterializedSummary || len(m.Indexes) != 0 || m.Files || m.Schedule != nil || m.Release != nil || m.WorkflowPolicy != nil || m.QueryPolicy != nil || m.ReplicaReads || m.RecordScope != "" ||
		m.Bulk == nil || *m.Bulk || len(m.Actions) != 2 || !slices.Contains(m.Actions, "list") || !slices.Contains(m.Actions, "find") || len(m.CustomActions) > 0 {
		return fmt.Errorf("existing table requires a dedicated read-only list and find module")
	}
	if !validExistingName(t.Schema) || !validExistingName(t.Table) || !validExistingName(t.ID) || !validExistingName(t.Version) || t.ID == t.Version ||
		len(m.Fields) < 1 || len(m.Fields) > 40 || len(t.Columns) != len(m.Fields) {
		return fmt.Errorf("invalid existing table or column count")
	}
	seen := map[string]bool{t.ID: true, t.Version: true}
	for name, f := range m.Fields {
		c := t.Columns[name]
		if !sqlField.MatchString(name) || !validExistingName(c) || seen[c] || !f.Public() || f.Index || f.Unique || f.Array || f.Computed != nil || f.Numbering != nil || !slices.Contains([]string{"string", "text", "integer", "boolean", "uuid"}, f.Type) {
			return fmt.Errorf("invalid existing column for %s", name)
		}
		seen[c] = true
	}
	return nil
}

func RequireExistingTable(m Module) Module {
	if m.ExistingTable == nil {
		panic("missing existing table mapping")
	}
	if err := m.ValidateStorage(); err != nil {
		panic(err)
	}
	return m
}
