package schema

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"

	"golang.org/x/text/currency"
	"golang.org/x/text/language"
)

type Rule struct {
	Kind   string   `json:"kind"`
	Fields []string `json:"fields"`
}

func (f Field) Exact() bool {
	switch f.Type {
	case "decimal", "percentage", "money", "quantity":
		return true
	}
	return false
}

// Keep the original numeric min/max API for callers that construct Go
// fields. Decimal bounds must never pass through float64.
func (f *Field) UnmarshalJSON(data []byte) error {
	type field Field
	var raw struct{ Type string }
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	value := field(*f)
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if (Field{Type: raw.Type}).Exact() {
		v := struct {
			*field
			Min *string `json:"min"`
			Max *string `json:"max"`
		}{field: &value}
		if err := dec.Decode(&v); err != nil {
			return err
		}
		if v.Min != nil {
			if value.MinExact != "" || *v.Min == "" {
				return fmt.Errorf("invalid decimal minimum")
			}
			value.MinExact = *v.Min
		}
		if v.Max != nil {
			if value.MaxExact != "" || *v.Max == "" {
				return fmt.Errorf("invalid decimal maximum")
			}
			value.MaxExact = *v.Max
		}
	} else {
		// Normalized Node references repeat "to" as "target". Legacy action
		// inputs may include a null copyOf marker. Neither can override a link.
		wire := struct {
			*field
			CopyOf json.RawMessage `json:"copyOf"`
			Target *string         `json:"target"`
		}{field: &value}
		if err := dec.Decode(&wire); err != nil {
			return err
		}
		if wire.CopyOf != nil && string(wire.CopyOf) != "null" || wire.Target != nil && (value.Type != "ref" || *wire.Target != value.To && value.To != "__parent__") {
			return fmt.Errorf("invalid reference metadata")
		}
	}
	*f = Field(value)
	return nil
}

func (f Field) exactValue(v any) error {
	s, ok := v.(string)
	if !ok || !f.ValidPrecision() || len(s) > f.Precision+2 {
		return validationMessage("must be an exact decimal string.")
	}
	if match, _ := regexp.MatchString(f.DecimalPattern(), s); !match || strings.HasPrefix(s, "-") && strings.Trim(s, "-0.") == "" {
		return validationMessage("invalid decimal precision or scale.")
	}
	n, ok := new(big.Rat).SetString(s)
	if !ok {
		return validationMessage("invalid decimal.")
	}
	if f.Type == "percentage" && (n.Sign() < 0 || n.Cmp(big.NewRat(100, 1)) > 0) {
		return validationMessage("percentage must be between zero and 100.")
	}
	for _, bound := range []struct {
		value   string
		minimum bool
	}{{f.MinExact, true}, {f.MaxExact, false}} {
		if bound.value == "" {
			continue
		}
		other, ok := new(big.Rat).SetString(bound.value)
		if !ok || bound.minimum && n.Cmp(other) < 0 || !bound.minimum && n.Cmp(other) > 0 {
			return validationMessage("outside the permitted decimal range.")
		}
	}
	return nil
}

var formats = map[string]*regexp.Regexp{
	"bigInteger": regexp.MustCompile(`^(0|-?[1-9][0-9]{0,999})$`),
	"uuid":       regexp.MustCompile(`(?i)^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`),
	"ulid":       regexp.MustCompile(`^[0-7][0-9A-HJKMNP-TV-Z]{25}$`),
	"phone":      regexp.MustCompile(`^\+[1-9][0-9]{6,14}$`),
}

func validCountry(v string) bool {
	r, err := language.ParseRegion(v)
	return err == nil && len(v) == 2 && r.String() == v && r.IsCountry() && !r.IsPrivateUse()
}
func validCurrency(v string) bool {
	c, err := currency.ParseISO(v)
	return err == nil && c.String() == v && v != "XXX"
}
func dateOnly(v string) bool { _, err := time.Parse(time.DateOnly, v); return err == nil }
func (f Field) validFormat(s string) bool {
	if pattern := formats[f.Type]; pattern != nil {
		return pattern.MatchString(s)
	}
	switch f.Type {
	case "richText":
		return richText(s)
	case "secret":
		return len(s) >= 12 && len(s) <= 1024
	case "encrypted":
		return len(s) > 0
	case "currency":
		return validCurrency(s) && (len(f.Currencies) == 0 || slices.Contains(f.Currencies, s))
	case "country":
		return validCountry(s)
	case "dateOnly":
		return dateOnly(s)
	case "timeOnly":
		_, err := time.Parse(time.TimeOnly, s)
		return err == nil && len(s) == 8
	case "timestamp":
		_, err := time.Parse(time.RFC3339Nano, s)
		return err == nil && len(s) <= 35 && !strings.Contains(s, ",")
	case "duration":
		_, err := time.ParseDuration(s)
		return err == nil
	case "url":
		u, err := url.Parse(s)
		return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil && !strings.ContainsAny(s, " \t\n\r")
	}
	return true
}

func (f Field) Structured() bool {
	switch f.Type {
	case "polymorphicRef", "document", "geometry", "money", "quantity", "dateRange", "address", "coordinates", "localizedText", "object":
		return true
	}
	return false
}
func (f Field) validateObject(value any) error {
	o, ok := value.(map[string]any)
	if !ok {
		return validationMessage("expected object.")
	}
	str := func(k string) string { v, _ := o[k].(string); return v }
	switch f.Type {
	case "polymorphicRef":
		if len(o) != 2 || !slices.Contains(f.Targets, str("module")) || strings.TrimSpace(str("id")) == "" {
			return validationMessage("invalid polymorphic reference.")
		}
	case "document":
		if len(o) != 2 || str("fileId") == "" || !digestFormat.MatchString(str("sha256")) {
			return validationMessage("invalid document reference.")
		}
	case "geometry":
		if !validGeometry(o) {
			return validationMessage("invalid GeoJSON geometry.")
		}
	case "money":
		c := str("currency")
		if len(o) != 2 || !validCurrency(c) || len(f.Currencies) > 0 && !slices.Contains(f.Currencies, c) {
			return validationMessage("invalid currency.")
		}
		return f.exactValue(o["amount"])
	case "quantity":
		u := str("unit")
		if len(o) != 2 || strings.TrimSpace(u) == "" || len(u) > 32 || len(f.Units) > 0 && !slices.Contains(f.Units, u) {
			return validationMessage("invalid unit.")
		}
		return f.exactValue(o["value"])
	case "dateRange":
		start, end := str("start"), str("end")
		if len(o) != 2 || !dateOnly(start) || !dateOnly(end) || start > end {
			return validationMessage("invalid date range.")
		}
	case "coordinates":
		lat, ok1 := o["latitude"].(float64)
		lon, ok2 := o["longitude"].(float64)
		if len(o) != 2 || !ok1 || !ok2 || math.IsNaN(lat) || math.IsNaN(lon) || math.Abs(lat) > 90 || math.Abs(lon) > 180 {
			return validationMessage("invalid coordinates.")
		}
	case "address":
		if !validCountry(str("country")) || str("city") == "" || str("line1") == "" {
			return validationMessage("address requires country, city and line1.")
		}
		for k := range o {
			if !slices.Contains([]string{"line1", "line2", "city", "region", "postalCode", "country"}, k) || strings.TrimSpace(str(k)) == "" {
				return validationMessage("invalid address field.")
			}
		}
	case "localizedText":
		if len(o) == 0 {
			return validationMessage("expected at least one translation.")
		}
		for k := range o {
			tag, err := language.Parse(k)
			if err != nil || tag.String() != k || strings.TrimSpace(str(k)) == "" {
				return validationMessage("invalid translation.")
			}
		}
	case "object":
		for k := range o {
			if _, ok := f.Properties[k]; !ok {
				return validationMessage("unknown nested property.")
			}
		}
		for k, property := range f.Properties {
			if err := property.Validate(o[k]); err != nil {
				return fmt.Errorf("property %s %w", k, err)
			}
		}
	}
	return nil
}

func matches(conditions, record map[string]any) bool {
	for k, want := range conditions {
		if got, ok := record[k]; !ok || !reflect.DeepEqual(got, want) {
			return false
		}
	}
	return true
}
func (f Field) Visible(r map[string]any) bool { return matches(f.VisibleWhen, r) }
func (f Field) Mutable(r map[string]any) bool { return matches(f.MutableWhen, r) }
func (f Field) RequiredFor(r map[string]any) bool {
	return f.Required || len(f.RequiredWhen) > 0 && matches(f.RequiredWhen, r)
}

func (f Field) validateArray(values []any) error {
	if f.MinItems != nil && len(values) < *f.MinItems || f.MaxItems != nil && len(values) > *f.MaxItems {
		return validationMessage("invalid array length.")
	}
	if f.UniqueItems {
		seen := map[string]bool{}
		for _, v := range values {
			raw, err := json.Marshal(v)
			if err != nil || seen[string(raw)] {
				return validationMessage("expected distinct values.")
			}
			seen[string(raw)] = true
		}
	}
	return nil
}
