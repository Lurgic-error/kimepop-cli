package core

import (
	"encoding/json"
	"math"
	"strings"
	"unicode/utf8"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
)

// Reviewed selections use an exclusive envelope so older services reject the
// request instead of silently dropping preconditions. The normal write use
// case still owns authorization, concurrency, journal and delivery.
func queryBatch(m Module, action string, body map[string]json.RawMessage) ([]Record, error) {
	invalid := application.Problem{Code: "VALIDATION_ERROR", Message: "Check the selected records, versions and action.", Field: "queryBatch"}
	var op, reason string
	var items []Record
	if json.Unmarshal(body["op"], &op) != nil || op != action || json.Unmarshal(body["queryBatch"], &items) != nil || len(items) == 0 || len(items) > 100 {
		return nil, invalid
	}
	switch action {
	case "archive", "delete":
		if len(body) != 3 || json.Unmarshal(body["reason"], &reason) != nil {
			return nil, invalid
		}
		reason = strings.TrimSpace(reason)
		if reason == "" || utf8.RuneCountInString(reason) > 1000 {
			return nil, invalid
		}
	case "update", "restore":
		if len(body) != 2 {
			return nil, invalid
		}
	default:
		return nil, invalid
	}
	seen := map[string]bool{}
	for _, item := range items {
		id, _ := item[m.ID].(string)
		v, _ := item["version"].(float64)
		if id == "" || id != strings.TrimSpace(id) || seen[id] || v < 1 || v > 9007199254740991 || v != math.Trunc(v) {
			return nil, invalid
		}
		seen[id] = true
		if action != "update" {
			if len(item) != 2 {
				return nil, invalid
			}
			if reason != "" {
				item["reason"] = reason
			}
			continue
		}
		if len(item) < 3 {
			return nil, invalid
		}
		for key, value := range item {
			if key == m.ID || key == "version" {
				continue
			}
			f, ok := m.Fields[key]
			if !ok || !f.Public() || f.Locked() || f.Computed != nil || f.Numbering != nil {
				return nil, invalid
			}
			switch value.(type) {
			case string, bool, nil, float64:
			default:
				return nil, invalid
			}
		}
	}
	return items, nil
}
