package schema

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
)

// Index column order affects which prefixes SQL can search. Preserve source
// order through both the spec and generated module JSON round trips.
func (i Index) Columns() []string {
	if len(i.order) != len(i.Fields) {
		return slices.Sorted(maps.Keys(i.Fields))
	}
	// A single renamed column retains its position. For a newly constructed
	// index or multiple replacements the map alone cannot specify an order.
	columns := slices.Clone(i.order)
	missing := -1
	for pos, name := range columns {
		if _, ok := i.Fields[name]; ok {
			continue
		}
		if missing >= 0 {
			return slices.Sorted(maps.Keys(i.Fields))
		}
		missing = pos
	}
	if missing >= 0 {
		for name := range i.Fields {
			if !slices.Contains(i.order, name) {
				columns[missing] = name
				break
			}
		}
	}
	return columns
}

type indexData Index

func (i *Index) UnmarshalJSON(data []byte) error {
	var parsed indexData
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&parsed); err != nil {
		return err
	}
	var raw struct{ Fields json.RawMessage }
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	dec = json.NewDecoder(bytes.NewReader(raw.Fields))
	if token, err := dec.Token(); err != nil || token != json.Delim('{') {
		return fmt.Errorf("index fields must be an object")
	}
	for dec.More() {
		token, err := dec.Token()
		if err != nil {
			return err
		}
		parsed.order = append(parsed.order, token.(string))
		if err = dec.Decode(new(json.RawMessage)); err != nil {
			return err
		}
	}
	if len(parsed.order) == 0 {
		return fmt.Errorf("index must contain at least one field")
	}
	if len(parsed.order) != len(parsed.Fields) {
		return fmt.Errorf("duplicate index column")
	}
	*i = Index(parsed)
	return nil
}

func (i Index) MarshalJSON() ([]byte, error) {
	var fields bytes.Buffer
	fields.WriteByte('{')
	for n, k := range i.Columns() {
		if n > 0 {
			fields.WriteByte(',')
		}
		key, _ := json.Marshal(k)
		val, _ := json.Marshal(i.Fields[k])
		fields.Write(key)
		fields.WriteByte(':')
		fields.Write(val)
	}
	fields.WriteByte('}')
	return json.Marshal(struct {
		Fields  json.RawMessage `json:"fields"`
		Options any             `json:"options"`
	}{fields.Bytes(), i.Options})
}

func (m Module) NeedsLookupIndex() bool {
	if len(m.Display) == 0 || m.Display[0] == m.ID {
		return false
	}
	k := m.Display[0]
	f := m.Fields[k]
	if f.Index || f.Unique {
		return false
	}
	for _, idx := range m.Indexes {
		cols := idx.Columns()
		if len(cols) > 0 && cols[0] == k && idx.Fields[k] != TextIndex && idx.Options.Collation == nil && len(idx.Options.Partial) == 0 {
			return false
		}
	}
	return true
}
