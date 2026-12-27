package scaffold

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Use the same defaults for API documentation and derived test inputs.
// This does not alter the authored declaration or set a persistence default.
func withExample(name string, f schema.Field) schema.Field {
	if f.Protected() || f.ManagedFile() || f.Type == "polymorphicRef" || f.Type == "geometry" {
		return f
	}
	if f.Example != nil {
		return f
	}
	switch f.Type {
	case "money", "quantity":
		scalar := f
		scalar.Type = "decimal"
		scalar.Array = false
		value := withExample(name, scalar).Example
		if f.Type == "money" {
			code := "TZS"
			if len(f.Currencies) > 0 {
				code = f.Currencies[0]
			}
			f.Example = object{"amount": value, "currency": code}
		} else {
			unit := "kg"
			if len(f.Units) > 0 {
				unit = f.Units[0]
			}
			f.Example = object{"value": value, "unit": unit}
		}
	case "dateOnly":
		f.Example = "2026-04-27"
	case "timeOnly":
		f.Example = "12:00:00"
	case "uuid":
		f.Example = "46d063fc-fbfb-4fd4-831e-147fab2f7734"
	case "ulid":
		f.Example = "01ARZ3NDEKTSV4RRFFQ69G5FAV"
	case "url":
		f.Example = "https://example.org"
	case "phone":
		f.Example = "+255712345678"
	case "country":
		f.Example = "TZ"
	case "currency":
		f.Example = "TZS"
	case "duration":
		f.Example = "24h"
	case "bigInteger":
		f.Example = "9007199254740993"
	case "coordinates":
		f.Example = object{"latitude": -6.0, "longitude": 39.0}
	case "dateRange":
		f.Example = object{"start": "2026-01-01", "end": "2026-02-01"}
	case "address":
		f.Example = object{"country": "TZ", "line1": "Office", "city": "Dar es Salaam"}
	case "localizedText":
		f.Example = object{"en": "Hello", "sw": "Habari"}
	case "object":
		values := object{}
		for key, child := range f.Properties {
			if value := sample(withExample(key, child)); value != nil {
				values[key] = value
			}
		}
		f.Example = values
	case "decimal", "percentage":
		f.Example = "1"
		if f.Scale > 0 && f.ValidPrecision() {
			f.Example = "1." + strings.Repeat("0", f.Scale)
		}
	case "number", "integer":
		f.Example = 1.0
	case "boolean":
		f.Example = true
	case "date", "timestamp":
		f.Example = "2026-04-27T00:00:00.000Z"
	case "enum":
		if len(f.Values) > 0 {
			f.Example = f.Values[0]
		}
	case "email":
		f.Example = "person@example.org"
	case "objectId":
		f.Example = "665f1c2e9a4b1c0012ab34cd"
	case "json":
		f.Example = object{}
	default:
		base := "Example " + name
		if f.MinLength != nil && *f.MinLength > len(base) && *f.MinLength <= 1024 {
			base += strings.Repeat("x", *f.MinLength-len(base))
		}
		f.Example = base
	}
	return f
}

// Prefer valid authored examples. For constraints we cannot synthesize (for
// instance an arbitrary regular expression), require an explicit example
// before generating a positive case rather than emitting a broken test.
func sample(f schema.Field) any {
	if f.Array {
		f.Array = false
		examples, ok := f.Example.([]any)
		if !ok {
			examples = []any{f.Example}
		}
		if len(examples) == 0 {
			examples = []any{nil}
		}
		var values []any
		for _, example := range examples {
			f.Example = example
			if v := sample(f); v != nil {
				values = append(values, v)
			}
		}
		if len(values) == 0 {
			return nil
		}
		return values
	}
	if f.Example != nil && f.Validate(f.Example) == nil {
		return f.Example
	}
	var v any = "value"
	switch f.Type {
	case "date":
		v = "2026-04-27T00:00:00.000Z"
	case "email":
		v = "person@example.org"
	case "objectId":
		v = "665f1c2e9a4b1c0012ab34cd"
	case "actor":
		v = object{"userId": "sample"}
	case "json":
		v = object{}
	case "attachment":
		v = object{"attachmentId": "id", "originalName": "a", "storedName": "a", "mimeType": "text/plain", "url": "/sample", "size": 1.0}
	case "enum":
		if len(f.Values) == 0 {
			return nil
		}
		v = f.Values[0]
	case "boolean":
		v = true
	case "number", "integer":
		n := 1.0
		if f.Min != nil {
			n = max(n, *f.Min)
			if f.Type == "integer" {
				n = math.Ceil(n)
			}
		}
		if f.Max != nil {
			n = min(n, *f.Max)
			if f.Type == "integer" {
				n = math.Floor(n)
			}
		}
		v = n
	default:
		s := "value"
		if f.MinLength != nil && *f.MinLength > len(s) && *f.MinLength <= 1024 {
			s += strings.Repeat("x", *f.MinLength-len(s))
		}
		if f.MaxLength != nil && *f.MaxLength < len(s) {
			s = s[:*f.MaxLength]
		}
		v = s
	}
	if f.Validate(v) != nil {
		return nil
	}
	return v
}

// Derive the expected permission from declarations independently of the
// route compiler. A custom override takes precedence over a resource grant.
func expectedGrants(m schema.Module) []byte {
	var grants []string
	for _, r := range m.Routes {
		a := m.CustomActions[r.Action]
		op := r.Action
		if m.AuditTrail && op == "auditHistory" {
			op = "audit"
		}
		if m.ValidateCreate && op == "validateCreate" {
			op = "create"
		}
		if m.Unarchive && op == "unarchive" {
			op = "restore"
		}
		if op == "list" || op == "find" || op == "lookup" || a.Target == "query" {
			op = "read"
		}
		grant := a.Permission
		if grant == "" {
			grant = m.Permissions[op]
		}
		if grant == "" {
			grant = m.Entity + ":" + op
		}
		grants = append(grants, grant)
	}
	raw, _ := json.Marshal(grants)
	return raw
}

func expectedRefs(m schema.Module) []byte {
	refs := map[string]schema.Field{}
	for k, f := range m.Fields {
		if f.Type == "ref" {
			refs[k] = f
		}
	}
	raw, _ := json.Marshal(refs)
	return raw
}

func examples(m schema.Module) []byte {
	create, entity := object{}, object{}
	for name, f := range m.Fields {
		if v := sample(withExample(name, f)); v != nil {
			if !f.Internal {
				create[name] = v
			}
			if !f.InputOnly {
				entity[name] = v
			}
		}
	}
	request, _ := json.Marshal(create)
	stored, _ := json.Marshal(entity)
	return fmt.Appendf(nil, banner+`package module
 import("encoding/json";"testing")
 func TestCreateExample(t *testing.T){checkExample(t,%q,true)}
 func TestEntityExample(t *testing.T){checkExample(t,%q,false)}
 func checkExample(t *testing.T,raw string,create bool){
 m:=Definition()
 var values map[string]any
 if err:=json.Unmarshal([]byte(raw),&values);err!=nil{t.Fatal(err)}
 for name,value:=range values{
 f,ok:=m.Fields[name]
 if !ok || create&&f.Internal || !create&&f.InputOnly{t.Errorf("unexpected field %%s",name);continue}
 if err:=f.Validate(value);err!=nil{t.Errorf("%%s: %%v",name,err)}
 if f.Parent&&(f.Filterable==nil||*f.Filterable)&&!f.ListFilter(){t.Error("missing parent filter",name)}
 }
 }
 func TestActionInputs(t *testing.T){
 for action,a:=range Definition().CustomActions{
 for name,f:=range a.Input{if f.Required&&f.Validate(nil)==nil{t.Errorf("%%s accepted missing %%s",action,name)}}
 }
 }
 `, request, stored)
}
