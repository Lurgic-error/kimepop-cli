package scaffold

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Generate the model used by the authored validation hook. Optional scalars
// are pointers so a missing value stays distinct from false, zero or "".
func entitySource(m schema.Module) (string, error) {
	var b strings.Builder
	seen := map[string]bool{}
	b.WriteString("type Entity struct {\n")
	add := func(name, key, kind string) error {
		if seen[name] {
			return fmt.Errorf("%s: fields collide on Go name %s", m.Key, name)
		}
		seen[name] = true
		fmt.Fprintf(&b, "%s %s `json:%q`\n", name, kind, key)
		return nil
	}
	add("ID", m.ID, "string")
	add("Version", "version", "int")
	add("IsArchived", "isArchived", "bool")
	add("CreatedAt", "createdAt", "string")
	add("CreatedBy", "createdBy", "Record")
	add("LastModifiedAt", "lastModifiedAt", "string")
	add("LastModifiedBy", "lastModifiedBy", "Record")
	add("ArchivedAt", "archivedAt", "*string")
	add("ArchivedBy", "archivedBy", "Record")
	add("ArchiveReason", "archiveReason", "*string")
	add("Metadata", "metadata", "Record")
	if len(m.Statuses) > 0 {
		add("Status", "status", "string")
	}
	for _, key := range slices.Sorted(maps.Keys(m.Fields)) {
		field := m.Fields[key]
		if field.InputOnly {
			continue
		}
		kind := goFieldType(field, "Record")
		if err := add(strings.ToUpper(key[:1])+key[1:], key, kind); err != nil {
			return "", err
		}
	}
	b.WriteString("}\n")
	return b.String(), nil
}

func goFieldType(field schema.Field, record string) string {
	kind := "string"
	if field.Structured() {
		kind = record
	}
	switch field.Type {
	case "number":
		kind = "float64"
	case "integer":
		kind = "int64"
	case "boolean":
		kind = "bool"
	case "actor", "attachment", "json":
		kind = record
	}
	if field.Array {
		kind = "[]" + kind
	} else if !field.Required && kind != record {
		kind = "*" + kind
	}
	return kind
}
