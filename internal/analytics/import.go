// Package analytics handles already scoped service datasets. It does not
// grant database access or discover fields from arbitrary source records.
package analytics

import (
	"context"
	"crypto/sha256"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type Row map[string]any
type Access struct {
	User, Tenant, Department string
	ScopeRevision            string
	Permissions              []string
}

func (a Access) allows(tenant, permission string) bool {
	return a.User != "" && tenant != "" && a.Tenant == tenant && permission != "" && slices.Contains(a.Permissions, permission)
}

type Field struct {
	Source, Name, Kind string
	Required           bool
}
type Mapping struct {
	Name, Key         string
	Version, SkipRows int
	Fields            []Field
}
type Issue struct {
	Row           int
	Field, Reason string
}
type Run struct {
	At            time.Time
	Actor, Action string
	Count         int
}
type Batch struct {
	Mapping            Mapping
	Tenant, Author, ID string
	Rows               []Row
	Errors             []Issue
	History            []Run
}

var ident = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_]{0,99}$`)
var errInput = errors.New("invalid or unauthorized dataset")

func (m Mapping) header() []string {
	var row []string
	for _, f := range m.Fields {
		row = append(row, f.Source)
	}
	return row
}
func (m Mapping) CSVTemplate() []byte {
	if !m.valid() {
		return nil
	}
	var b strings.Builder
	w := csv.NewWriter(&b)
	_ = w.Write(m.header())
	w.Flush()
	return []byte(b.String())
}
func (m Mapping) valid() bool {
	if !ident.MatchString(m.Name) || m.Version <= 0 || len(m.Fields) == 0 || len(m.Fields) > 128 || m.SkipRows < 0 || m.SkipRows > 1000 {
		return false
	}
	names, sources := map[string]bool{}, map[string]bool{}
	for _, f := range m.Fields {
		if !ident.MatchString(f.Name) || !ident.MatchString(f.Source) || names[f.Name] || sources[f.Source] || !slices.Contains([]string{"text", "integer", "boolean", "date", "decimal"}, f.Kind) {
			return false
		}
		names[f.Name], sources[f.Source] = true, true
	}
	return names[m.Key]
}
func (f Field) convert(s string) (any, error) {
	if len(s) > 65535 {
		return nil, errInput
	}
	if strings.TrimSpace(s) == "" {
		if f.Required {
			return nil, errInput
		}
		return nil, nil
	}
	switch f.Kind {
	case "integer":
		return strconv.ParseInt(s, 10, 64)
	case "boolean":
		switch s {
		case "true", "1":
			return true, nil
		case "false", "0":
			return false, nil
		}
		return nil, errInput
	case "date":
		_, err := time.Parse(time.DateOnly, s)
		return s, err
	case "decimal":
		if !numeric.MatchString(s) || len(s) > 100 {
			return nil, errInput
		}
	}
	return s, nil
}

var numeric = regexp.MustCompile(`^-?[0-9]+([.][0-9]+)?$`)

func (b Batch) fingerprint() string {
	data, err := json.Marshal([]any{b.Tenant, b.Author, b.Mapping, b.Rows, b.Errors})
	if err != nil {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256(data))
}
func (m Mapping) Preview(p Access, format string, src io.Reader, validate func(Row) error) (Batch, error) {
	var b Batch
	if !p.allows(p.Tenant, m.Name+":import") || !m.valid() {
		return b, errInput
	}
	data, err := io.ReadAll(io.LimitReader(src, (8<<20)+1))
	if err != nil || len(data) > 8<<20 {
		return b, errInput
	}
	var records []map[string]string
	switch format {
	case "json":
		if m.SkipRows != 0 || schema.CheckJSON(data) != nil {
			return b, errInput
		}
		dec := json.NewDecoder(strings.NewReader(string(data)))
		dec.UseNumber()
		var input []Row
		if dec.Decode(&input) != nil {
			return b, errInput
		}
		for _, row := range input {
			raw := map[string]string{}
			for k, val := range row {
				switch v := val.(type) {
				case nil:
					raw[k] = ""
				case string, bool, json.Number:
					raw[k] = fmt.Sprint(v)
				default:
					return b, errInput
				}
			}
			records = append(records, raw)
		}
	case "xml":
		if m.SkipRows != 0 {
			return b, errInput
		}
		records, err = xmlRows(data)
	case "csv", "xlsx":
		var grid [][]string
		if format == "csv" {
			reader := csv.NewReader(strings.NewReader(string(data)))
			reader.FieldsPerRecord = -1
			grid, err = reader.ReadAll()
		} else {
			grid, err = workbook(data)
		}
		if err != nil || len(grid) <= m.SkipRows {
			return b, errInput
		}
		header := grid[m.SkipRows]
		if len(header) != len(m.Fields) {
			return b, errInput
		}
		known := m.header()
		for i, name := range header {
			if !slices.Contains(known, name) || slices.Contains(header[:i], name) {
				return b, errInput
			}
		}
		for _, values := range grid[m.SkipRows+1:] {
			if !slices.ContainsFunc(values, func(s string) bool { return s != "" }) {
				continue
			}
			if len(header) != len(values) {
				return b, errInput
			}
			row := map[string]string{}
			for i, name := range header {
				row[name] = values[i]
			}
			records = append(records, row)
		}
	default:
		return b, errInput
	}
	if err != nil || len(records) == 0 || len(records) > 50000 {
		return b, errInput
	}
	b = Batch{Mapping: m, Tenant: p.Tenant, Author: p.User}
	seen := map[any]bool{}
	names := m.header()
	for n, raw := range records {
		for name := range raw {
			if !slices.Contains(names, name) {
				return Batch{}, errInput
			}
		}
		row := Row{}
		failed := false
		for _, f := range m.Fields {
			v, err := f.convert(raw[f.Source])
			if err != nil {
				b.Errors = append(b.Errors, Issue{n + 1, f.Name, "invalid"})
				failed = true
				continue
			}
			row[f.Name] = v
		}
		if failed {
			continue
		}
		if key := row[m.Key]; key == nil || seen[key] {
			b.Errors = append(b.Errors, Issue{n + 1, m.Key, "missing or duplicate"})
			continue
		} else {
			seen[key] = true
		}
		if validate != nil && validate(maps.Clone(row)) != nil {
			b.Errors = append(b.Errors, Issue{n + 1, "", "business validation"})
			continue
		}
		b.Rows = append(b.Rows, row)
	}
	b.ID = b.fingerprint()
	return b, nil
}
func (b Batch) ErrorFile() []byte {
	var out strings.Builder
	w := csv.NewWriter(&out)
	_ = w.Write([]string{"row", "field", "issue"})
	for _, i := range b.Errors {
		_ = w.Write([]string{strconv.Itoa(i.Row), i.Field, i.Reason})
	}
	w.Flush()
	return []byte(out.String())
}

// ImportRepository owns authorization, revision checks and write history.
// Commit each chunk and its offset together. Reject rollback on intervening
// record changes. Do not accept a batch or digest from an untrusted client.
type ImportRepository interface {
	Write(context.Context, string, int, []Row) error
	Count(context.Context, string) (int, error)
	Undo(context.Context, string, int, string) error
}

func (b *Batch) Apply(ctx context.Context, p Access, r ImportRepository, chunk int, progress func(int)) error {
	if r == nil || b.Author != p.User || !p.allows(b.Tenant, b.Mapping.Name+":import") || chunk < 0 || b.ID == "" || len(b.Errors) != 0 || b.fingerprint() != b.ID || len(b.Rows) == 0 {
		return errInput
	}
	start, err := r.Count(ctx, b.ID)
	if err != nil {
		return err
	}
	if start < 0 || start > len(b.Rows) || chunk == 0 && start != 0 && start != len(b.Rows) {
		return errInput
	}
	b.History = append(b.History, Run{time.Now().UTC(), p.User, "reconciled", start})
	if chunk == 0 {
		chunk = len(b.Rows)
	}
	for start < len(b.Rows) {
		if err := ctx.Err(); err != nil {
			return err
		}
		end := min(start+min(chunk, len(b.Rows)), len(b.Rows))
		if err = r.Write(ctx, b.ID, start, b.Rows[start:end]); err != nil {
			return err
		}
		b.History = append(b.History, Run{time.Now().UTC(), p.User, "committed", end})
		if progress != nil {
			progress(end)
		}
		start = end
	}
	return nil
}
func (b *Batch) Rollback(ctx context.Context, p Access, r ImportRepository, reason string) error {
	if p.User == b.Author || !p.allows(b.Tenant, b.Mapping.Name+":rollback") || strings.TrimSpace(reason) == "" || b.ID == "" || b.fingerprint() != b.ID {
		return errInput
	}
	count, err := r.Count(ctx, b.ID)
	if err != nil || count < 1 || count > len(b.Rows) {
		return errInput
	}
	if err = r.Undo(ctx, b.ID, count, reason); err != nil {
		return err
	}
	b.History = append(b.History, Run{time.Now().UTC(), p.User, "rollback", count})
	return nil
}
