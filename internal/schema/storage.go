package schema

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
)

var sqlModule = regexp.MustCompile("^[a-zA-Z][a-zA-Z0-9]*(/[a-zA-Z][a-zA-Z0-9]*)*$")
var sqlField = regexp.MustCompile("^[a-zA-Z][a-zA-Z0-9_]*$")

func (m Module) NativeFields() []string {
	var names []string
	for _, k := range slices.Sorted(maps.Keys(m.Fields)) {
		f := m.Fields[k]
		if !f.InputOnly && !f.Internal && !f.Protected() {
			names = append(names, k)
		}
	}
	return names
}

// ValidateStorage applies a separate allowlist at the DDL boundary.
func (m Module) ValidateStorage() error {
	if m.ExistingTable != nil {
		return m.validateExistingTable()
	}
	if (m.MaterializedSummary || m.Partitions != 0) && m.Storage != "relational" {
		return fmt.Errorf("partitions and summaries require relational storage")
	}
	if m.Partitions != 0 {
		if m.Partitions < 2 || m.Partitions > 64 {
			return fmt.Errorf("invalid hash partition count")
		}
		for _, f := range m.Fields {
			if f.Unique {
				return fmt.Errorf("global uniqueness needs unpartitioned storage")
			}
		}
		for _, idx := range m.Indexes {
			if idx.Options.Unique {
				return fmt.Errorf("global uniqueness needs unpartitioned storage")
			}
		}
	}
	if (m.Storage == "" || m.Storage == "document") && len(m.Columns) == 0 {
		return nil
	}
	if m.Storage == "relational" {
		if len(m.Columns) > 0 {
			return fmt.Errorf("relational fields are derived from the specification")
		}
		m.Columns = m.NativeFields()
		if len(m.Columns) > 40 {
			return fmt.Errorf("too many native columns")
		}
		for _, k := range m.Columns {
			if strings.HasPrefix(strings.ToLower(k), "kp_") {
				return fmt.Errorf("reserved native column")
			}
		}
		for _, idx := range m.Indexes {
			if len(idx.Options.Partial) > 0 || idx.Options.Collation != nil || idx.Options.Sparse {
				return fmt.Errorf("unsupported native index options")
			}
			for key, d := range idx.Fields {
				if !slices.Contains(m.Columns, key) || d == TextIndex {
					return fmt.Errorf("invalid native index")
				}
			}
		}
	} else if m.Storage != "hybrid" {
		return fmt.Errorf("unknown storage strategy %s", m.Storage)
	}
	if len(m.Columns) == 0 || len(m.Columns) > 128 || !sqlModule.MatchString(m.Key) || len(m.Key) > 48 || m.IAM {
		return fmt.Errorf("%s: invalid storage configuration", m.Key)
	}
	seen := map[string]bool{"id": true, "module": true, "version": true}
	for _, key := range m.Columns {
		f, ok := m.Fields[key]
		if !ok || !sqlField.MatchString(key) || len(key) > 63 || seen[strings.ToLower(key)] || !f.Public() || f.Array || f.Computed != nil || f.Numbering != nil {
			return fmt.Errorf("invalid projected column %s", key)
		}
		seen[strings.ToLower(key)] = true
		switch f.Type {
		case "string", "text", "enum", "integer", "boolean", "dateOnly", "timestamp", "uuid", "ref", "currency", "country", "ulid":
		case "decimal", "percentage":
			if !f.ValidPrecision() {
				return fmt.Errorf("invalid projected decimal")
			}
		default:
			return fmt.Errorf("unsupported projected type %s", f.Type)
		}
	}
	return nil
}
