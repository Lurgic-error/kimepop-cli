// Package locale renders trusted service-owned translation templates.
package locale

import (
	"embed"
	"encoding/json"
	"errors"
	"maps"
	"strconv"
	"strings"
	"text/template"
	"time"
	_ "time/tzdata"
)

//go:embed en.json sw.json
var packs embed.FS
var errInvalid = errors.New("invalid localization settings")

type Pack struct {
	zone     *time.Location
	month    time.Month
	country  string
	labels   map[string]string
	language string
}

func Load(language, country, zone string, month time.Month) (*Pack, error) {
	if language != "sw" && language != "en" || country != "TZ" && country != "US" && country != "GB" || month < 1 || month > 12 || zone == "" {
		return nil, errInvalid
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		return nil, errInvalid
	}
	raw, err := packs.ReadFile(language + ".json")
	if err != nil {
		return nil, err
	}
	p := &Pack{loc, month, country, map[string]string{}, language}
	return p, p.Extend(raw, []string{"field.name", "error.required", "notice.due", "document.title", "reference.open"})
}
func (p *Pack) Extend(raw []byte, required []string) error {
	var values map[string]string
	if json.Unmarshal(raw, &values) != nil || values == nil {
		return errInvalid
	}
	for _, k := range required {
		if strings.TrimSpace(values[k]) == "" {
			return errInvalid
		}
	}
	for k, v := range values {
		if _, err := template.New(k).Parse(v); err != nil || v == "" {
			return errInvalid
		}
	}
	maps.Copy(p.labels, values)
	return nil
}
func (p *Pack) Text(key string, vars map[string]string) (string, error) {
	if p.labels[key] == "" {
		return "", errInvalid
	}
	t, err := template.New(key).Option("missingkey=error").Parse(p.labels[key])
	if err != nil {
		return "", errInvalid
	}
	var b strings.Builder
	if err = t.Execute(&b, vars); err != nil {
		return "", errInvalid
	}
	return b.String(), nil
}
func (p *Pack) Date(t time.Time) string {
	layout := "02/01/2006"
	if p.country == "US" {
		layout = "01/02/2006"
	}
	return t.In(p.zone).Format(layout)
}
func (p *Pack) Year(t time.Time) int {
	at := t.In(p.zone)
	if at.Month() < p.month {
		return at.Year() - 1
	}
	return at.Year()
}
func group(s string) string {
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}
func (p *Pack) Number(v int64) string { return amount(v, 0) }
func (p *Pack) Money(v int64, currency string, scale int) string {
	if scale < 0 || scale > 18 || len(currency) != 3 {
		return ""
	}
	for _, c := range currency {
		if c < 'A' || c > 'Z' {
			return ""
		}
	}
	return currency + " " + amount(v, scale)
}
func amount(v int64, scale int) string {
	raw := strconv.FormatInt(v, 10)
	sign := ""
	if v < 0 {
		sign = "-"
		raw = raw[1:]
	}
	raw = strings.Repeat("0", max(0, 1+scale-len(raw))) + raw
	end := len(raw) - scale
	result := sign + group(raw[:end])
	if scale > 0 {
		result += "." + raw[end:]
	}
	return result
}
