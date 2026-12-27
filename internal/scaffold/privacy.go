package scaffold

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"regexp"
	"slices"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

var personalName = regexp.MustCompile(`(?i)(email|mobile|phone|passport|nationalid|taxid|address|birth|password|secret|token|fullname|firstname|lastname|accountnumber)`)

func sensitivity(k string, f schema.Field) string {
	switch {
	case f.Classification != "":
		return f.Classification
	case f.Protected():
		return f.Type
	case f.Internal:
		return "internal"
	case f.InputOnly:
		return "input-only"
	case personalName.MatchString(k) || slices.Contains([]string{"email", "phone", "address", "coordinates", "geometry", "actor"}, f.Type):
		return "suspected"
	default:
		return "unclassified"
	}
}
func inventory(m schema.Module) []object {
	var result []object
	var walk func(string, map[string]schema.Field)
	walk = func(prefix string, fs map[string]schema.Field) {
		for _, key := range slices.Sorted(maps.Keys(fs)) {
			f := fs[key]
			result = append(result, object{"module": m.Key, "field": prefix + key, "type": f.Type, "classification": sensitivity(key, f), "readPermission": f.ReadPermission, "writePermission": f.WritePermission, "mask": f.Mask, "exported": slices.Contains(m.ExportFields, prefix+key)})
			walk(prefix+key+".", f.Properties)
		}
	}
	walk("", m.Fields)
	return result
}

// Never copy examples, defaults, identifiers or user-supplied enum literals.
func privacyFixtures(m schema.Module, count int) ([]object, error) {
	if count < 1 || count > 10000 || count*len(m.Fields) > 100000 {
		return nil, fmt.Errorf("fixture limit exceeded")
	}
	rows := make([]object, count)
	for i := range rows {
		row := object{}
		for name, f := range m.Fields {
			if !f.Public() || f.Locked() || f.Array || f.Structured() {
				continue
			}
			var v any
			switch f.Type {
			case "string":
				v = fmt.Sprintf("sample-%d", i+1)
			case "email":
				v = fmt.Sprintf("sample-%d@example.invalid", i+1)
			case "integer", "number":
				v = float64(i + 1)
			case "boolean":
				v = i%2 == 0
			case "dateOnly", "timeOnly", "date", "timestamp", "decimal", "percentage", "bigInteger", "url", "duration":
				f.Example = nil
				v = withExample(name, f).Example
			default:
				continue
			}
			if v != nil && f.Validate(v) == nil {
				row[name] = v
			}
		}
		rows[i] = row
	}
	return rows, nil
}

func (p project) pseudonyms(m schema.Module, file string) ([]object, error) {
	key, err := base64.StdEncoding.DecodeString(os.Getenv("KIMEPOP_PSEUDONYM_KEY"))
	if err != nil || len(key) != 32 {
		return nil, errors.New("supply a 32-byte base64 KIMEPOP_PSEUDONYM_KEY")
	}
	defer clear(key)
	rows, err := privacyInput[object](file)
	if err != nil {
		return nil, err
	}
	cells := 0
	for i, row := range rows {
		if row == nil {
			return nil, errors.New("invalid record")
		}
		clean := object{}
		for name, value := range row {
			field, ok := m.Fields[name]
			if !ok || field.Internal || field.InputOnly || field.Protected() || value == nil {
				continue
			}
			cells++
			if cells > 100000 {
				return nil, errors.New("too many fields")
			}
			mac := hmac.New(sha256.New, key)
			if err = json.NewEncoder(mac).Encode([]any{"kp-privacy-v1", p.Name, m.Key, name, value}); err != nil {
				return nil, errors.New("invalid field")
			}
			clean[name] = base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
		}
		rows[i] = clean
	}
	return rows, nil
}

func (p project) privacy(args []string, o options, out io.Writer) error {
	enc := json.NewEncoder(out)
	if args[0] == "inventory" && len(args) == 1 {
		fields := []object{}
		for _, k := range slices.Sorted(maps.Keys(p.modules)) {
			fields = append(fields, inventory(p.modules[k])...)
		}
		return enc.Encode(fields)
	}
	if len(args) != 2 {
		return fmt.Errorf("specify a module")
	}
	m, ok := p.modules[args[1]]
	if !ok || m.IAM {
		return fmt.Errorf("expected a business module")
	}
	var rows []object
	var err error
	switch args[0] {
	case "register":
		rows, err = processingRegister(m, o.input)
	case "discover":
		rows, err = discover(m, o.input)
	case "release":
		rows, err = anonymousRelease(m, o)
	case "anonymize":
		rows, err = anonymousCounts(m, o)
	case "fixtures":
		rows, err = privacyFixtures(m, o.count)
	case "pseudonymize":
		rows, err = p.pseudonyms(m, o.input)
	default:
		return fmt.Errorf("unknown privacy command")
	}
	if err != nil {
		return err
	}
	return enc.Encode(rows)
}

func privacyInput[T any](file string) ([]T, error) {
	f, err := os.Open(file)
	if err != nil {
		return nil, errors.New("cannot open input")
	}
	defer f.Close()
	const limit = 8 << 20
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	defer clear(data)
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	d.DisallowUnknownFields()
	var rows []T
	if err != nil || len(data) > limit || schema.CheckJSON(data) != nil || d.Decode(&rows) != nil || rows == nil || len(rows) > 10000 {
		return nil, errors.New("expected a bounded JSON array of records")
	}
	return rows, nil
}
