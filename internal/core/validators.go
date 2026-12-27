package core

import (
	"errors"
	"maps"
	"net/http"
	"slices"

	"golang.org/x/text/language"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

func validationFailure(w http.ResponseWriter, r *http.Request, err error) bool {
	var issue app.ValidationFailure
	if !errors.As(err, &issue) {
		return false
	}
	keys := slices.Sorted(maps.Keys(issue.Definition.Messages))
	if len(keys) == 0 {
		return false
	}
	if i := slices.Index(keys, "en"); i >= 0 {
		keys[0], keys[i] = keys[i], keys[0]
	}
	tags := make([]language.Tag, len(keys))
	for i, key := range keys {
		tags[i] = language.Make(key)
	}
	_, index := language.MatchStrings(language.NewMatcher(tags), r.Header.Get("Accept-Language"))
	w.Header().Set("Content-Language", keys[index])
	w.Header().Add("Vary", "Accept-Language")
	if problemDetails(w, problem{400, "VALIDATION_ERROR", issue.Definition.Messages[keys[index]]}, []string{issue.Field}) {
		return true
	}
	send(w, 400, Record{"success": false, "message": issue.Definition.Messages[keys[index]], "error": Record{"code": "VALIDATION_ERROR", "rule": issue.Definition.Code, "details": []string{issue.Field}}})
	return true
}
