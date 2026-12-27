package schema

import (
	"regexp"
	"strings"

	"golang.org/x/text/language"
)

// A named validator can use one expression everywhere or require a
// country-specific expression. Missing countries fail closed.
type Validator struct {
	Code         string            `json:"code"`
	CountryField string            `json:"countryField,omitempty"`
	Pattern      string            `json:"pattern,omitempty"`
	Patterns     map[string]string `json:"patterns,omitempty"`
	Messages     map[string]string `json:"messages"`
}

func (v Validator) ValidDefinition(fields map[string]Field) bool {
	if !regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`).MatchString(v.Code) || len(v.Messages) == 0 {
		return false
	}
	for key, s := range v.Messages {
		tag, err := language.Parse(key)
		if err != nil || tag.String() != key || strings.TrimSpace(s) == "" || len(s) > 512 {
			return false
		}
	}
	valid := func(pattern string) bool {
		_, err := regexp.Compile(pattern)
		return err == nil && len(pattern) > 0 && len(pattern) <= 1024
	}
	if v.CountryField == "" {
		return len(v.Patterns) == 0 && valid(v.Pattern)
	}
	field := fields[v.CountryField]
	if field.Type != "country" || field.Array || !field.Public() || v.Pattern != "" || len(v.Patterns) == 0 {
		return false
	}
	for c, pattern := range v.Patterns {
		if !validCountry(c) || !valid(pattern) {
			return false
		}
	}
	return true
}

func (v Validator) Accepts(row map[string]any, value any) bool {
	pattern := v.Pattern
	if v.CountryField != "" {
		country, _ := row[v.CountryField].(string)
		pattern = v.Patterns[country]
	}
	s, ok := value.(string)
	if !ok || pattern == "" {
		return false
	}
	matches, err := regexp.MatchString(pattern, s)
	return err == nil && matches
}
