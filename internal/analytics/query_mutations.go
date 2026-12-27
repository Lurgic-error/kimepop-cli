package analytics

import (
	"math"
	"slices"
	"strings"
	"unicode/utf8"
)

// Mutation is a detached command for the owning service's matching bulk
// route. Building it does not write to storage or confer any permissions.
type Mutation struct {
	Action string `json:"op"`
	Items  []Row  `json:"queryBatch"`
	Reason string `json:"reason,omitempty"`
}

func (q QuerySet) Update(idField string, changes Row) (Mutation, error) {
	return q.mutation(idField, "update", "", changes, nil)
}

// BulkUpdate requires exactly one patch per selected ID. The command keeps
// query order even if the patch map arrived in a different order.
func (q QuerySet) BulkUpdate(idField string, changes map[string]Row) (Mutation, error) {
	if changes == nil {
		return Mutation{}, errInput
	}
	return q.mutation(idField, "update", "", nil, changes)
}

func (q QuerySet) Archive(idField, reason string) (Mutation, error) {
	return q.mutation(idField, "archive", reason, nil, nil)
}
func (q QuerySet) Restore(idField string) (Mutation, error) {
	return q.mutation(idField, "restore", "", nil, nil)
}
func (q QuerySet) Delete(idField, reason string) (Mutation, error) {
	return q.mutation(idField, "delete", reason, nil, nil)
}

func (q QuerySet) mutation(idField, action, reason string, common Row, changes map[string]Row) (Mutation, error) {
	reason = strings.TrimSpace(reason)
	if (action == "archive" || action == "delete") && (reason == "" || !utf8.ValidString(reason) || utf8.RuneCountInString(reason) > 1000) {
		return Mutation{}, errInput
	}
	rows, err := q.List()
	if err != nil {
		return Mutation{}, err
	}
	if len(rows) < 1 || len(rows) > 100 || changes != nil && len(changes) != len(rows) {
		return Mutation{}, errInput
	}
	cmd := Mutation{Action: action, Reason: reason}
	seen := make(map[string]bool, len(rows))
	for _, row := range rows {
		id, _ := row[idField].(string)
		value, ok := scalar(row["version"])
		v, _ := value.(float64)
		if !ok || v < 1 || math.Trunc(v) != v || id == "" || strings.TrimSpace(id) != id || seen[id] {
			return Mutation{}, errInput
		}
		seen[id] = true
		item := Row{idField: id, "version": row["version"]}
		if action == "update" {
			patch := common
			if changes != nil {
				patch = changes[id]
			}
			if len(patch) == 0 {
				return Mutation{}, errInput
			}
			for key, value := range patch {
				switch key {
				case idField, "version", "status", "metadata", "isArchived", "createdAt", "updatedAt", "createdBy", "updatedBy", "archivedBy", "archivedAt":
					return Mutation{}, errInput
				}
				if _, ok := scalar(value); !ok || !slices.Contains(q.fields, key) {
					return Mutation{}, errInput
				}
				item[key] = value
			}
		}
		cmd.Items = append(cmd.Items, item)
	}
	return cmd, nil
}
