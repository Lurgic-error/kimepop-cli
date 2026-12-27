package core

import (
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Compatibility is a server-side migration choice. Never let a caller select
// weaker parsing, or apply legacy casts to protected fields.
func nodeCompatible(m Module, modules string) bool {
	if m.Enterprise || m.IAM || m.Key == "" || m.QueryPolicy != nil || m.PrivacySubject != "" {
		return false
	}
	for key := range strings.SplitSeq(modules, ",") {
		if strings.TrimSpace(key) == m.Key {
			return true
		}
	}
	return false
}

func nodeQuery(m Module, action string, params application.Parameters) {
	for key, values := range params {
		if action == "lookup" && key == "q" {
			params[key] = []string{strings.Join(values, ",")}
		}
		if action != "list" {
			continue
		}
		switch key {
		case "sort":
			if len(values) > 1 {
				delete(params, key)
			}
		case "isArchived", "includeArchived":
			// Invalid flags never broaden visibility.
			if len(values) == 1 && values[0] != "true" && values[0] != "false" {
				params[key] = []string{"false"}
			}
		default:
			if f, ok := m.Fields[key]; ok && f.ListFilter() && f.Type == "string" && len(values) > 1 {
				params[key] = []string{strings.Join(values, ",")}
			}
		}
	}
}

func nodeInputs(fields map[string]schema.Field, row Record) {
	for k, v := range row {
		f, ok := fields[k]
		if !ok || !f.Public() || f.WritePermission != "" || f.ReadPermission != "" || f.Computed != nil || f.Numbering != nil {
			continue
		}
		if f.Array {
			if values, ok := v.([]any); ok {
				for i, item := range values {
					values[i] = nodeScalar(f.Type, item)
				}
			}
		} else {
			row[k] = nodeScalar(f.Type, v)
		}
	}
}

func nodeScalar(kind string, v any) any {
	switch kind {
	case "boolean":
		switch v.(type) {
		case nil, bool, string, float64:
			return v == true || v == "true"
		}
	case "number":
		switch x := v.(type) {
		case nil:
			return float64(0)
		case bool:
			if x {
				return float64(1)
			}
			return float64(0)
		case string:
			s := strings.TrimSpace(x)
			if s == "" {
				return float64(0)
			}
			if len(s) > 2 && (s[:2] == "0x" || s[:2] == "0X") {
				if n, err := strconv.ParseUint(s[2:], 16, 53); err == nil {
					return float64(n)
				}
			}
		}
	case "date":
		n, ok := v.(float64)
		if (ok || v == nil) && math.Trunc(n) == n && n >= -62135596800000 && n <= 253402300799999 {
			return time.UnixMilli(int64(n)).UTC().Format("2006-01-02T15:04:05.000Z")
		}
	}
	return v
}
