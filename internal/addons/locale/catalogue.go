package locale

import (
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

var (
	labelKey = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$`)
	slot     = regexp.MustCompile(`\{\{\.[a-zA-Z][a-zA-Z0-9_]*\}\}`)
)

func slots(text string) ([]string, error) {
	if len(text) > 4096 || !utf8.ValidString(text) || strings.TrimSpace(text) == "" || strings.ContainsAny(slot.ReplaceAllString(text, ""), "{}") {
		return nil, errInvalid
	}
	names := slot.FindAllString(text, -1)
	slices.Sort(names)
	return names, nil
}

// WithCatalogue creates a separate pack from a reviewed English/Kiswahili
// dictionary. Neither a failed validation nor a successful load changes p.
func (p *Pack) WithCatalogue(data map[string]map[string]string) (*Pack, error) {
	en, sw := data["en"], data["sw"]
	if len(data) != 2 || len(en) == 0 || len(en) > 1000 || len(en) != len(sw) {
		return nil, errInvalid
	}
	for key, message := range en {
		_, used := p.labels[key]
		if used || len(key) > 128 || !labelKey.MatchString(key) {
			return nil, errInvalid
		}
		a, err := slots(message)
		b, other := slots(sw[key])
		if err != nil || other != nil || !slices.Equal(a, b) {
			return nil, errInvalid
		}
	}
	next := *p
	next.labels = maps.Clone(p.labels)
	maps.Copy(next.labels, data[p.language])
	return &next, nil
}

// Labels renders a server-selected set of labels for a client. A missing
// key or value fails the entire selection before any response is sent.
func (p *Pack) Labels(keys []string, values map[string]string) (map[string]string, error) {
	if len(keys) == 0 || len(keys) > 250 {
		return nil, errInvalid
	}
	result := make(map[string]string, len(keys))
	for _, key := range keys {
		if _, seen := result[key]; seen || !labelKey.MatchString(key) {
			return nil, errInvalid
		}
		text, err := p.Text(key, values)
		if err != nil {
			return nil, err
		}
		result[key] = text
	}
	return result, nil
}
