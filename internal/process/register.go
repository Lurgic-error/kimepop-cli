package process

import (
	"cmp"
	"encoding/csv"
	"errors"
	"io"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type Entry struct {
	Code   string `json:"code"`
	Parent string `json:"parent,omitempty"`
	Label  string `json:"label"`
	Order  int    `json:"order"`
	Active bool   `json:"active"`
}
type Register map[string]Entry
type CodeList struct {
	SchemaVersion int     `json:"schemaVersion"`
	Resource      string  `json:"resource"`
	Version       int     `json:"version"`
	Items         []Entry `json:"items"`
}
type Dependencies struct {
	Tenant, Resource string
	Counts           map[string]int
}

func (Register) requiresDependencies() {}

var errRegister = errors.New("invalid or unauthorized reference data")
var columns = []string{"code", "parent", "label", "order", "active"}

func safeCell(s string) bool {
	return s != "" && utf8.ValidString(s) && strings.TrimSpace(s) == s && !strings.ContainsAny(s[:1], "=+-@") && strings.IndexFunc(s, unicode.IsControl) < 0
}
func (r Register) valid() bool {
	if len(r) == 0 || len(r) > 10000 || !acyclic(r, func(e Entry) string { return e.Parent }) {
		return false
	}
	for code, e := range r {
		if e.Code != code || !safeCell(code) || !safeCell(e.Label) || e.Order < 0 || len(code) > 128 || len(e.Label) > 1024 || e.Active && e.Parent != "" && !r[e.Parent].Active {
			return false
		}
	}
	return true
}
func ReadRegister(in io.Reader) (Register, error) {
	limited := &io.LimitedReader{R: in, N: 4<<20 + 1}
	reader := csv.NewReader(limited)
	names, err := reader.Read()
	if err != nil || !slices.Equal(names, columns) {
		return nil, errRegister
	}
	r := Register{}
	for {
		fields, err := reader.Read()
		if err == io.EOF {
			break
		}
		if err != nil || len(r) >= 10000 {
			return nil, errRegister
		}
		order, err := strconv.Atoi(fields[3])
		if err != nil || fields[4] != "true" && fields[4] != "false" {
			return nil, errRegister
		}
		if _, dup := r[fields[0]]; dup {
			return nil, errRegister
		}
		r[fields[0]] = Entry{fields[0], fields[1], fields[2], order, fields[4] == "true"}
	}
	if limited.N == 0 || !r.valid() {
		return nil, errRegister
	}
	return r, nil
}
func (r Register) Propose(h *History[Register], p Principal, at time.Time, valid Interval, supersedes int, reason string) error {
	if h == nil || !r.valid() {
		return errRegister
	}
	return h.Propose(p, at, valid, r, supersedes, reason)
}
func Usage(h History[Register], p Principal, d Dependencies) (map[string]int, error) {
	if !p.allows(h.Tenant, h.Resource+":usage") || d.Tenant != h.Tenant || d.Resource != h.Resource || d.Counts == nil {
		return nil, errRegister
	}
	for k, n := range d.Counts {
		if k == "" || n < 0 {
			return nil, errRegister
		}
	}
	return maps.Clone(d.Counts), nil
}

// ApproveRegister requires a complete usage snapshot produced inside the
// same transaction as the approval. Never use counts supplied by a client.
func ApproveRegister(h *History[Register], p Principal, at time.Time, reason string, usage Dependencies) error {
	if h == nil || h.Pending == nil || !h.Pending.Value.valid() || !h.can(p, at, "approve") || p.ID == h.Pending.Author || strings.TrimSpace(reason) == "" {
		return errRegister
	}
	counts, err := Usage(*h, p, usage)
	if err != nil {
		return err
	}
	for code, n := range counts {
		if n > 0 && !h.Pending.Value[code].Active {
			return errRegister
		}
	}
	return h.recordDecision(p, at, true, reason)
}
func Codes(h History[Register], p Principal, day, asOf time.Time) (CodeList, error) {
	if !p.allows(h.Tenant, h.Resource+":read") {
		return CodeList{}, errRegister
	}
	row, ok := h.At(day, asOf)
	if !ok || !row.Value.valid() {
		return CodeList{}, errRegister
	}
	result := CodeList{SchemaVersion: 1, Resource: h.Resource, Version: row.Number, Items: []Entry{}}
	for _, e := range row.Value {
		if e.Active {
			result.Items = append(result.Items, e)
		}
	}
	slices.SortFunc(result.Items, func(a, b Entry) int { return cmp.Or(cmp.Compare(a.Order, b.Order), cmp.Compare(a.Code, b.Code)) })
	return result, nil
}
func (list CodeList) Lookup(code string) (Entry, bool) {
	for _, e := range list.Items {
		if e.Code == code && e.Active {
			return e, true
		}
	}
	return Entry{}, false
}
func ExportRegister(h History[Register], p Principal, day, asOf time.Time) (string, error) {
	if !p.allows(h.Tenant, h.Resource+":export") || !p.allows(h.Tenant, h.Resource+":read") {
		return "", errRegister
	}
	row, ok := h.At(day, asOf)
	if !ok || !row.Value.valid() {
		return "", errRegister
	}
	var b strings.Builder
	w := csv.NewWriter(&b)
	if err := w.Write(columns); err != nil {
		return "", err
	}
	for _, code := range slices.Sorted(maps.Keys(row.Value)) {
		e := row.Value[code]
		if err := w.Write([]string{code, e.Parent, e.Label, strconv.Itoa(e.Order), strconv.FormatBool(e.Active)}); err != nil {
			return "", err
		}
	}
	w.Flush()
	return b.String(), w.Error()
}
