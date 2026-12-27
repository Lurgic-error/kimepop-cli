package store

import (
	"context"
	"slices"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

// DocumentProtection lets managed document repositories use the same field
// keys and authenticated record format as the SQL store. Keys stay private.
type DocumentProtection struct{ fields protection }

func ProtectDocuments(ctx context.Context, modules []app.Module) (DocumentProtection, error) {
	for _, m := range modules {
		for _, f := range m.Fields {
			if f.Type == "encrypted" {
				fields, err := encryption(ctx, modules, nil)
				if err != nil {
					return DocumentProtection{}, err
				}
				return DocumentProtection{fields}, nil
			}
		}
	}
	return DocumentProtection{}, nil
}

func (p DocumentProtection) Enabled(module string) bool { return len(p.fields.fields[module]) > 0 }

func (p DocumentProtection) Protects(module, field string) bool {
	return slices.Contains(p.fields.fields[module], field)
}

func (p DocumentProtection) Encode(module, id string, row app.Record) ([]byte, error) {
	return p.fields.encode(module, id, row)
}

func (p DocumentProtection) Decode(module, id string, raw []byte) (app.Record, error) {
	return p.fields.decode(module, id, raw)
}
