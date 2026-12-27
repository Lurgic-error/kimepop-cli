package gui

import "encoding/json"

// Match the portable declarations in web/project-model.mjs. Carry only
// allowlisted names. Neither an environment value nor a command is portable.
func portableSetup(raw json.RawMessage, service map[string]any) json.RawMessage {
	var plan map[string]any
	if json.Unmarshal(raw, &plan) != nil || len(plan) != 4 || plan["version"] != float64(1) {
		return nil
	}
	engine, _ := service["runtime"].(string)
	database, _ := service["database"].(string)
	if database == "" || plan["database"] != database {
		return nil
	}
	connection := "DATABASE_URL"
	switch engine {
	case "node":
		if plan["generator"] != "kimepop" {
			return nil
		}
		if database == "mongodb" {
			connection = "MONGO_URI"
		}
	case "go":
		if plan["generator"] != "kimepop-go" {
			return nil
		}
	default:
		return nil
	}
	profiles, ok := plan["environments"].([]any)
	if !ok || len(profiles) == 0 || len(profiles) > 4 {
		return nil
	}
	seen := map[string]bool{}
	for _, rawProfile := range profiles {
		profile, ok := rawProfile.(map[string]any)
		if !ok || len(profile) != 3 {
			return nil
		}
		name, _ := profile["name"].(string)
		local := name == "development" || name == "testing"
		if seen[name] || !local && name != "staging" && name != "production" {
			return nil
		}
		seen[name] = true
		settings := map[string]bool{connection: true, "PORT": true, "API_PREFIX": true, "LOG_LEVEL": true, "AUTH_MODE": true}
		checks := map[string]bool{"tests": local, "integration": local}
		for key, allowed := range map[string]map[string]bool{"settings": settings, "checks": checks} {
			list, ok := profile[key].([]any)
			if !ok || len(list) > len(allowed) {
				return nil
			}
			for _, item := range list {
				value, ok := item.(string)
				if !ok || !allowed[value] {
					return nil
				}
				delete(allowed, value)
			}
		}
	}
	// Re-encode the checked values instead of forwarding raw input bytes.
	encoded, err := json.Marshal(plan)
	if err != nil {
		return nil
	}
	return encoded
}
