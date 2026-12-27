package store

import (
	"context"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

type protection struct {
	active   string
	wrapping map[string]cipher.AEAD
	match    map[[2]string]bool
	search   []byte
	aead     cipher.AEAD
	fields   map[string][]string
}

func encryption(ctx context.Context, modules []app.Module, source FieldKeySource) (protection, error) {
	p := protection{fields: map[string][]string{}, match: map[[2]string]bool{}}
	if err := p.configure(ctx, source); err != nil {
		return p, err
	}
	for _, m := range modules {
		for name, f := range m.Fields {
			if f.Type != "encrypted" {
				continue
			}
			if p.aead == nil && (p.active == "" || os.Getenv("KIMEPOP_FIELD_KEY") != "") {
				key, err := base64.StdEncoding.DecodeString(os.Getenv("KIMEPOP_FIELD_KEY"))
				if err != nil || len(key) != 32 {
					return p, errors.New("encrypted fields require a 32-byte base64 KIMEPOP_FIELD_KEY")
				}
				p.aead, err = fieldCipher(key)
				clear(key)
				if err != nil {
					return p, err
				}
			}
			if f.ExactMatch {
				if len(p.search) != 32 {
					return p, errKeys
				}
				p.match[[2]string{m.Key, name}] = true
			}
			p.fields[m.Key] = append(p.fields[m.Key], name)
		}
	}
	return p, nil
}

func (p protection) encode(module, id string, row app.Record) ([]byte, error) {
	if len(p.fields[module]) == 0 {
		return json.Marshal(row)
	}
	stored := maps.Clone(row)
	for _, name := range p.fields[module] {
		if row[name] == nil {
			continue
		}
		text, ok := row[name].(string)
		if !ok {
			return nil, errors.New("invalid encrypted field type")
		}
		if p.active != "" {
			sealed, err := p.seal(module, id, name, text)
			if err != nil {
				return nil, err
			}
			stored[name] = sealed
			if p.match[[2]string{module, name}] {
				token, err := p.token(module, name, text)
				if err != nil {
					return nil, err
				}
				stored["_kp_match_"+name] = token
			}
			continue
		}
		aad, _ := json.Marshal([]string{"kp-v1", module, id, name})
		sealed := p.aead.Seal(nil, nil, []byte(text), aad)
		stored[name] = "kp-v1." + base64.RawStdEncoding.EncodeToString(sealed)
	}
	return json.Marshal(stored)
}
func (p protection) decode(module, id string, raw []byte) (app.Record, error) {
	var row app.Record
	if err := json.Unmarshal(raw, &row); err != nil {
		return nil, err
	}
	for key := range row {
		if strings.HasPrefix(key, "_kp_match_") {
			delete(row, key)
		}
	}
	invalid := errors.New("encrypted field authentication failed")
	for _, name := range p.fields[module] {
		if row[name] == nil {
			continue
		}
		text, _ := row[name].(string)
		if strings.HasPrefix(text, "kp-v2.") {
			value, err := p.open(module, id, name, text)
			if err != nil {
				return nil, invalid
			}
			row[name] = value
			continue
		}
		if p.aead == nil {
			return nil, invalid
		}
		value, ok := strings.CutPrefix(text, "kp-v1.")
		if !ok {
			return nil, invalid
		}
		sealed, err := base64.RawStdEncoding.DecodeString(value)
		if err != nil {
			return nil, invalid
		}
		aad, _ := json.Marshal([]string{"kp-v1", module, id, name})
		plain, err := p.aead.Open(nil, nil, sealed, aad)
		if err != nil {
			return nil, invalid
		}
		row[name] = string(plain)
	}
	return row, nil
}
