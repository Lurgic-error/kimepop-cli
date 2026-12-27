package contractgen

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Validation operates on exact JSON keys before the Go struct decoder
// can coerce case variants or fill in omitted fields with zero values.
type shape struct {
	Type                                     string
	Properties                               map[string]*shape
	Items                                    *shape
	Required                                 []string
	Enum                                     []string
	AdditionalProperties                     *bool
	MinLength, MaxLength, MinItems, MaxItems *int
	Minimum, Maximum                         *json.Number
	Pattern, Format                          string
	Default                                  json.RawMessage
	Description, Title                       string
	Example                                  any
}

func (s *shape) check(value any) error {
	invalid := errors.New("value does not match contract")
	switch s.Type {
	case "object":
		fields, ok := value.(map[string]any)
		if !ok {
			return invalid
		}
		for _, key := range s.Required {
			if _, ok := fields[key]; !ok {
				return fmt.Errorf("missing %s", key)
			}
		}
		for key, v := range fields {
			child, ok := s.Properties[key]
			if !ok {
				return invalid
			}
			if err := child.check(v); err != nil {
				return fmt.Errorf("%s: %w", key, err)
			}
		}
	case "array":
		list, ok := value.([]any)
		if !ok || s.MinItems != nil && len(list) < *s.MinItems || s.MaxItems != nil && len(list) > *s.MaxItems {
			return invalid
		}
		for _, v := range list {
			if err := s.Items.check(v); err != nil {
				return err
			}
		}
	case "boolean":
		if _, ok := value.(bool); !ok {
			return invalid
		}
	case "integer", "number":
		num, ok := value.(json.Number)
		if !ok {
			return invalid
		}
		if s.Type == "integer" {
			if _, err := num.Int64(); err != nil {
				return invalid
			}
		}
		_, err := num.Float64()
		value := exact(num)
		if err != nil || value == nil || s.Minimum != nil && value.Cmp(exact(*s.Minimum)) < 0 || s.Maximum != nil && value.Cmp(exact(*s.Maximum)) > 0 {
			return invalid
		}
	case "string":
		text, ok := value.(string)
		if !ok || !validFormat(s.Format, text) {
			return invalid
		}
		n := utf8.RuneCountInString(text)
		if s.MinLength != nil && n < *s.MinLength || s.MaxLength != nil && n > *s.MaxLength || len(s.Enum) > 0 && !slices.Contains(s.Enum, text) {
			return invalid
		}
		if s.Pattern != "" {
			if ok, err := regexp.MatchString(s.Pattern, text); err != nil || !ok {
				return invalid
			}
		}
	default:
		return invalid
	}
	return nil
}

var uuidText = regexp.MustCompile(`^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$`)
var timestampText = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt][0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?([Zz]|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$`)

func validFormat(format, text string) bool {
	switch format {
	case "":
		return true
	case "uuid":
		return uuidText.MatchString(text)
	case "date":
		_, err := time.Parse(time.DateOnly, text)
		return err == nil
	case "date-time":
		if !timestampText.MatchString(text) {
			return false
		}
		_, err := time.Parse(time.RFC3339, strings.ToUpper(text))
		return err == nil
	case "uri":
		u, err := url.Parse(text)
		return err == nil && u.IsAbs() && !strings.ContainsAny(text, " <>\\\x60{}|^\x22")
	}
	return false
}

func exact(value json.Number) *big.Rat {
	text := value.String()
	if len(text) > 256 {
		return nil
	}
	if idx := strings.IndexAny(text, "Ee"); idx >= 0 {
		exp, err := strconv.Atoi(text[idx+1:])
		if err != nil || exp > 1024 || exp < -1024 {
			return nil
		}
	}
	number, ok := new(big.Rat).SetString(text)
	if !ok {
		return nil
	}
	return number
}

func (s *shape) UnmarshalJSON(raw []byte) error {
	var fields map[string]json.RawMessage
	invalid := errors.New("invalid contract schema")
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return invalid
	}
	for key, v := range fields {
		if !slices.Contains(strings.Fields("type properties items required enum additionalProperties minLength maxLength minItems maxItems minimum maximum pattern description title example format default"), key) || string(v) == "null" {
			return invalid
		}
		if key == "format" && string(v) == `""` {
			return invalid
		}
		if (key == "minimum" || key == "maximum") && (v[0] == '"' || exact(json.Number(v)) == nil) {
			return invalid
		}
	}
	type declaration shape
	return json.Unmarshal(raw, (*declaration)(s))
}

func parseShape(raw string) (*shape, error) {
	var s shape
	d := json.NewDecoder(strings.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(&s); err != nil {
		return nil, err
	}
	return &s, nil
}
func decodeValue(raw []byte, rule string, target any) error {
	if len(raw) > 4<<20 || schema.CheckJSON(raw) != nil {
		return errors.New("invalid contract JSON")
	}
	spec, err := parseShape(rule)
	if err != nil {
		return err
	}
	var data any
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	if err = d.Decode(&data); err != nil {
		return err
	}
	if err = spec.check(data); err != nil {
		return err
	}
	return json.Unmarshal(raw, target)
}

type parameter struct {
	Name, In, Rule string
	Required       bool
}

func checkParameters(r *http.Request, parameters []parameter) error {
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return errors.New("invalid query")
	}
	for _, p := range parameters {
		var values []string
		switch p.In {
		case "path":
			if value := r.PathValue(p.Name); value != "" {
				values = []string{value}
			}
		case "query":
			values = q[p.Name]
		case "header":
			values = r.Header.Values(p.Name)
		default:
			return errors.New("unsupported parameter location")
		}
		if len(values) == 0 && !p.Required {
			continue
		}
		if len(values) != 1 {
			return fmt.Errorf("expected one %s", p.Name)
		}
		s, err := parseShape(p.Rule)
		if err != nil {
			return err
		}
		var v any = values[0]
		switch s.Type {
		case "boolean":
			if v != "true" && v != "false" {
				return errors.New("invalid boolean")
			}
			v, _ = strconv.ParseBool(values[0])
		case "integer", "number":
			if !json.Valid([]byte(values[0])) {
				return errors.New("invalid number")
			}
			v = json.Number(values[0])
		}
		if err = s.check(v); err != nil {
			return fmt.Errorf("%s: %w", p.Name, err)
		}
	}
	return nil
}
