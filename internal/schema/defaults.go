package schema

// DynamicDefault is the sole generated default allowed for a scalar type.
func DynamicDefault(kind string) string {
	switch kind {
	case "date", "timestamp":
		return "now"
	case "dateOnly":
		return "today"
	case "uuid":
		return "uuid"
	}
	return ""
}
