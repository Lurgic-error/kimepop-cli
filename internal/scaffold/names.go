package scaffold

import (
	"regexp"
	"strings"
)

// Keep the final-word vocabulary aligned with templates/core/utils/inflection.js.
var irregular = map[string]string{
	"person":         "people",
	"man":            "men",
	"woman":          "women",
	"child":          "children",
	"tooth":          "teeth",
	"foot":           "feet",
	"goose":          "geese",
	"mouse":          "mice",
	"louse":          "lice",
	"ox":             "oxen",
	"criterion":      "criteria",
	"phenomenon":     "phenomena",
	"datum":          "data",
	"medium":         "media",
	"memorandum":     "memoranda",
	"addendum":       "addenda",
	"curriculum":     "curricula",
	"index":          "indices",
	"appendix":       "appendices",
	"matrix":         "matrices",
	"vertex":         "vertices",
	"axis":           "axes",
	"analysis":       "analyses",
	"basis":          "bases",
	"crisis":         "crises",
	"diagnosis":      "diagnoses",
	"hypothesis":     "hypotheses",
	"parenthesis":    "parentheses",
	"synopsis":       "synopses",
	"thesis":         "theses",
	"status":         "statuses",
	"bonus":          "bonuses",
	"campus":         "campuses",
	"census":         "censuses",
	"focus":          "foci",
	"radius":         "radii",
	"alumnus":        "alumni",
	"syllabus":       "syllabi",
	"quiz":           "quizzes",
	"leaf":           "leaves",
	"life":           "lives",
	"knife":          "knives",
	"wife":           "wives",
	"shelf":          "shelves",
	"half":           "halves",
	"self":           "selves",
	"thief":          "thieves",
	"wolf":           "wolves",
	"news":           "news",
	"series":         "series",
	"species":        "species",
	"staff":          "staff",
	"equipment":      "equipment",
	"information":    "information",
	"evidence":       "evidence",
	"advice":         "advice",
	"furniture":      "furniture",
	"luggage":        "luggage",
	"software":       "software",
	"hardware":       "hardware",
	"revenue":        "revenue",
	"cash":           "cash",
	"feedback":       "feedback",
	"training":       "training",
	"research":       "research",
	"correspondence": "correspondence",
	"personnel":      "personnel",
	"aircraft":       "aircraft",
	"fish":           "fish",
	"sheep":          "sheep",
	"deer":           "deer",
	"means":          "means",
	"metadata":       "metadata",
	"data":           "data",
	"media":          "media",
}

var (
	nameRE = regexp.MustCompile("^[A-Za-z][A-Za-z0-9]*$")
	pathRE = regexp.MustCompile("^[A-Za-z][A-Za-z0-9-]*$")
	wordRE = regexp.MustCompile("([a-z0-9])([A-Z])")
	ies    = regexp.MustCompile("[^aeiou]y$")
	es     = regexp.MustCompile("(s|x|z|ch|sh)$")
)

func words(s string) []string {
	return strings.Fields(strings.ToLower(wordRE.ReplaceAllString(strings.NewReplacer("-", " ", "_", " ").Replace(s), "$1 $2")))
}

func camel(parts []string) string {
	s := parts[0]
	for _, w := range parts[1:] {
		s += strings.ToUpper(w[:1]) + w[1:]
	}
	return s
}

func plural(s string) string {
	if v, ok := irregular[s]; ok {
		return v
	}
	if ies.MatchString(s) {
		return strings.TrimSuffix(s, "y") + "ies"
	}
	if es.MatchString(s) {
		return s + "es"
	}
	return s + "s"
}

func singular(s string) string {
	if _, ok := irregular[s]; ok {
		return s
	}
	for k, v := range irregular {
		if v == s {
			return k
		}
	}
	if len(s) > 3 && strings.HasSuffix(s, "ies") && !strings.Contains("aeiou", s[len(s)-4:len(s)-3]) {
		return strings.TrimSuffix(s, "ies") + "y"
	}
	if strings.HasSuffix(s, "ses") && !strings.HasSuffix(s, "sses") {
		return strings.TrimSuffix(s, "s")
	}
	for _, suffix := range []string{"es", "s"} {
		if stem, ok := strings.CutSuffix(s, suffix); ok && len(stem) > 0 && !strings.HasSuffix(s, "ss") && plural(stem) == s {
			return stem
		}
	}
	return s
}

func names(name, one, many string) (string, string, string) {
	w := words(name)
	if len(w) == 0 {
		return "", "", ""
	}
	if one != "" {
		w = words(one)
	} else {
		w[len(w)-1] = singular(w[len(w)-1])
	}
	prefix := strings.ToUpper(strings.Join(w, "_"))
	entity := camel(w)
	if many != "" {
		w = words(many)
	} else {
		w[len(w)-1] = plural(w[len(w)-1])
	}
	return entity, strings.Join(w, "-"), prefix
}

// DefaultModuleEntity returns the name used by compile for an implicit grant.
// A collection override changes only the route, never the entity.
func DefaultModuleEntity(leaf string) string {
	entity, _, _ := names(leaf, "", "")
	return entity
}

// NewModuleNames resolves the exact ID prefix and mount for a new designer
// declaration. An explicit singular disables the uncountable fallback, just
// as it does in the add-module and add-sub-module commands.
func NewModuleNames(leaf, one, many string) (entity, override, route string, valid bool) {
	if one == "" {
		override, route, valid = NewModuleCollection(leaf, many)
		return DefaultModuleEntity(leaf), override, route, valid
	}
	if !nameRE.MatchString(one) {
		return "", "", "", false
	}
	entity, route, _ = names(leaf, one, many)
	return entity, many, route, entity != "" && route != "" && !strings.EqualFold(entity, camel(words(route)))
}

// NewModuleCollection resolves a new declaration's plural override and default
// route. Keep names() strict for existing specs, imports and explicit CLI flags.
func NewModuleCollection(leaf, override string) (plural, route string, valid bool) {
	entity, route, _ := names(leaf, "", override)
	if route == "" {
		return "", "", false
	}
	if strings.EqualFold(entity, camel(words(route))) {
		if override != "" {
			return "", "", false
		}
		override = leaf + "Entries"
		_, route, _ = names(leaf, "", override)
	}
	return override, route, true
}
