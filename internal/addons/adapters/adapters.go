// Package adapters implements the transaction and audit repository contract
// for services with bounded collections. It does not emulate optional ports.
package adapters

import (
	"cmp"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"io"
	"maps"
	"math"
	"math/big"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

var errUnsupported = errors.New("unsupported storage configuration")

type document struct {
	ID       string
	Revision int
	Payload  string
}
type storage interface {
	scan(bucket, id string) ([]document, error)
	change(bucket string, d document, expected int, remove bool) error
}
type transaction struct {
	storage
	scope        string
	unique       map[string][]string
	combinations map[string][][]string
	protection   store.DocumentProtection
	stored       bool
}

func key(parts ...string) string {
	b, _ := json.Marshal(parts)
	return fmt.Sprintf("%x", sha256.Sum256(b))
}
func (t transaction) bucket(module string) string { return key("record", t.scope, module) }
func unpack(doc document) (app.Record, error) {
	var row app.Record
	if json.Unmarshal([]byte(doc.Payload), &row) != nil || row == nil {
		return nil, errUnsupported
	}
	return row, nil
}

func (t transaction) read(module string, doc document) (app.Record, error) {
	if t.protection.Enabled(module) {
		row, err := t.protection.Decode(module, doc.ID, []byte(doc.Payload))
		if err != nil {
			return nil, err
		}
		if row == nil {
			return nil, errUnsupported
		}
		if !t.stored {
			return row, nil
		}
	}
	return unpack(doc)
}

func (t transaction) Get(module, id string) (app.Record, error) {
	if id == "" {
		return nil, app.ErrNotFound
	}
	docs, err := t.scan(t.bucket(module), id)
	if err != nil {
		return nil, err
	}
	if len(docs) == 0 {
		return nil, app.ErrNotFound
	}
	return t.read(module, docs[0])
}
func compare(a, b string, numeric bool) int {
	if numeric {
		x, ok := new(big.Rat).SetString(a)
		y, valid := new(big.Rat).SetString(b)
		if ok && valid {
			return x.Cmp(y)
		}
	}
	return cmp.Compare(a, b)
}
func (t transaction) Visit(module string, q app.Query, yield func(app.Record) bool) error {
	// Never forward a protected predicate to a storage driver, or apply one
	// to plaintext after decoding. These repositories have no blind-index port.
	private := func(field string) bool {
		name, _, _ := strings.Cut(field, ".")
		return strings.HasPrefix(name, "_kp_match_") || t.protection.Protects(module, name)
	}
	if len(q.EncryptedEqual) > 0 || private(q.PrefixField) || private(q.ReferenceField) {
		return errUnsupported
	}
	for field := range q.Equal {
		if private(field) {
			return errUnsupported
		}
	}
	for field := range q.Boolean {
		if private(field) {
			return errUnsupported
		}
	}
	for _, order := range q.Sort {
		if private(order.Field) {
			return errUnsupported
		}
	}
	var docs []document
	var err error
	if store, ok := t.storage.(interface {
		search(string, string, map[string]string) ([]document, error)
	}); ok && len(q.Equal) > 0 {
		docs, err = store.search(t.bucket(module), "", q.Equal)
	} else {
		docs, err = t.scan(t.bucket(module), "")
	}
	if err != nil {
		return err
	}
	type item struct {
		id  string
		row app.Record
	}
	var selected []item
next:
	for _, d := range docs {
		r, err := t.read(module, d)
		if err != nil {
			return err
		}
		if q.AfterID != "" && d.ID <= q.AfterID {
			continue
		}
		for k, v := range q.Equal {
			if x, ok := r[k]; !ok || fmt.Sprint(x) != v {
				continue next
			}
		}
		if q.Prefix != "" && !strings.HasPrefix(strings.ToLower(fmt.Sprint(r[q.PrefixField])), strings.ToLower(q.Prefix)) {
			continue
		}
		if len(q.IDs) > 0 {
			id := d.ID
			if q.ReferenceField != "" {
				id = fmt.Sprint(r[q.ReferenceField])
			}
			if !slices.Contains(q.IDs, id) {
				continue
			}
		}
		selected = append(selected, item{d.ID, r})
	}
	slices.SortFunc(selected, func(a, b item) int {
		for _, o := range q.Sort {
			n := compare(fmt.Sprint(a.row[o.Field]), fmt.Sprint(b.row[o.Field]), o.Numeric || o.Decimal)
			if n != 0 {
				if o.Descending {
					return -n
				}
				return n
			}
		}
		return cmp.Compare(a.id, b.id)
	})
	for _, s := range selected {
		if !yield(s.row) {
			break
		}
	}
	return nil
}
func (t transaction) put(module, id string, expected, next int, row app.Record) error {
	if module == "" || id == "" || expected < 0 || next < 1 || row == nil {
		return app.ErrConflict
	}
	b, err := t.encode(module, id, row)
	if err != nil {
		return err
	}
	if len(t.unique[module]) > 0 || len(t.combinations[module]) > 0 {
		docs, err := t.scan(t.bucket(module), "")
		if err != nil {
			return err
		}
		for _, d := range docs {
			if d.ID == id {
				continue
			}
			current, err := unpack(d)
			if err != nil {
				return err
			}
			for _, columns := range t.combinations[module] {
				if sameKey(columns, row, current) {
					return app.ErrConflict
				}
			}
			for _, field := range t.unique[module] {
				if row[field] != nil && fmt.Sprint(current[field]) == fmt.Sprint(row[field]) {
					return app.ErrConflict
				}
			}
		}
	}
	return t.change(t.bucket(module), document{id, next, string(b)}, expected, false)
}
func (t transaction) Save(m, id string, v int, r app.Record) error { return t.put(m, id, v-1, v, r) }
func (t transaction) SaveCopies(m, id string, v int, r app.Record) error {
	return t.put(m, id, v, v, r)
}
func (t transaction) Delete(m, id string, v int) error {
	if v <= 0 || id == "" {
		return app.ErrConflict
	}
	return t.change(t.bucket(m), document{ID: id}, v, true)
}

// Application snapshots are public by default. Repeat the projection for
// direct journal writes and for any historical snapshots made before upgrade.
func (t transaction) publicEvent(e app.Event) app.Event {
	if t.protection.Enabled(e.Module) {
		for _, snapshot := range []*app.Record{&e.Entity, &e.Previous, &e.Changes} {
			*snapshot = maps.Clone(*snapshot)
			maps.DeleteFunc(*snapshot, func(name string, _ any) bool {
				return t.protection.Protects(e.Module, name) || strings.HasPrefix(name, "_kp_match_")
			})
		}
	}
	return e
}

func (t transaction) Audit(e app.Event) error {
	b, err := json.Marshal(t.publicEvent(e))
	if err != nil {
		return err
	}
	return t.change(key("audit", t.scope), document{rand.Text(), 1, string(b)}, 0, false)
}

// Only the two repositories with numbering fences construct this write port.
// The preview wrapper deliberately exposes no Writer or NumberAllocator methods.
type numberTransaction struct {
	transaction
	fence func() error
}
type numberPreview struct{ app.Reader }

func (t transaction) preview() numberPreview {
	t.stored = true
	return numberPreview{t}
}

// VisitStored verifies the same sealed representation during a schema
// commit as during read-only preflight. No plaintext is sent to the reviewer.
func VisitStored(reader app.Reader, module string, yield func(app.Record) bool) error {
	if tx, ok := reader.(interface{ preview() numberPreview }); ok {
		reader = tx.preview()
	}
	return reader.Visit(module, app.Query{}, yield)
}

var _ app.NumberAllocator = numberTransaction{}
var _ app.HistoryReader = numberTransaction{}

// History reads the existing private journal in this transaction. The service
// authorizes the current record and each snapshot before imposing its limit.
// This adapter, like Query, is for bounded document collections.
func (t numberTransaction) History(module, id, event string, visit func(app.Event) bool) error {
	if module == "" || id == "" || visit == nil {
		return errUnsupported
	}
	docs, err := t.scan(key("audit", t.scope), "")
	if err != nil {
		return err
	}
	type item struct {
		at    time.Time
		entry app.Event
	}
	var history []item
	seen := make(map[string]bool)
	for _, doc := range docs {
		var e app.Event
		if doc.Revision != 1 || json.Unmarshal([]byte(doc.Payload), &e) != nil {
			return errUnsupported
		}
		if e.Module != module || e.ID != id || event != "" && e.EventName != event {
			continue
		}
		at, err := time.Parse(time.RFC3339Nano, e.OccurredAt)
		if err != nil || e.EventID == "" || e.EventName == "" || seen[e.EventID] {
			return errUnsupported
		}
		seen[e.EventID] = true
		history = append(history, item{at, t.publicEvent(e)})
	}
	slices.SortFunc(history, func(a, b item) int {
		if n := b.at.Compare(a.at); n != 0 {
			return n
		}
		return cmp.Compare(b.entry.EventID, a.entry.EventID)
	})
	for _, row := range history {
		if !visit(row.entry) {
			break
		}
	}
	return nil
}

func numberReader(reader app.Reader) (transaction, error) {
	switch t := reader.(type) {
	case numberTransaction:
		if t.fence != nil {
			if err := t.fence(); err != nil {
				return transaction{}, err
			}
		}
		return t.transaction, nil
	case numberPreview:
		if tx, ok := t.Reader.(transaction); ok {
			return tx, nil
		}
	}
	return transaction{}, errUnsupported
}

func validNumberKey(parts ...string) bool {
	for _, part := range parts {
		if part == "" || !utf8.ValidString(part) {
			return false
		}
	}
	return true
}
func validPattern(pattern string) bool {
	return strings.Count(pattern, "{number}") == 1 && !strings.ContainsAny(strings.Replace(pattern, "{number}", "", 1), "{}")
}

// Only an authenticated migration read can produce this private type. A
// string from a request, even one containing a valid envelope, is always
// protected as new data. The JSON form stays stable for the approval digest.
type storedField string

func (t transaction) encode(module, id string, row app.Record) ([]byte, error) {
	if t.protection.Enabled(module) {
		var stored, fresh bool
		for name, value := range row {
			if value == nil || !t.protection.Protects(module, name) {
				continue
			}
			if _, ok := value.(storedField); ok {
				stored = true
			} else {
				fresh = true
			}
		}
		if stored {
			if fresh {
				return nil, errUnsupported
			}
			// Preserve untouched envelopes byte-for-byte. Authenticate against
			// the destination record again before issuing the versioned write.
			raw, err := json.Marshal(row)
			if err != nil {
				return nil, err
			}
			if _, err := t.protection.Decode(module, id, raw); err != nil {
				return nil, err
			}
			return raw, nil
		}
	}
	return t.protection.Encode(module, id, row)
}

// NumberRecords keeps decimal and integer literals exact during an approved
// migration. Reject a stale payload even if the outer storage key is valid.
func NumberRecords(tx app.Reader, module string) (map[string]app.Record, error) {
	t, err := numberReader(tx)
	if err != nil {
		return nil, err
	}
	if !validNumberKey(module) {
		return nil, errUnsupported
	}
	docs, err := t.scan(t.bucket(module), "")
	if err != nil {
		return nil, err
	}
	if len(docs) > 10000 {
		return nil, errors.New("number migration exceeds 10000 records")
	}
	rows := make(map[string]app.Record, len(docs))
	for _, doc := range docs {
		var row app.Record
		dec := json.NewDecoder(strings.NewReader(doc.Payload))
		dec.UseNumber()
		if !validNumberKey(doc.ID) || rows[doc.ID] != nil || doc.Revision < 1 || dec.Decode(&row) != nil || dec.Decode(new(any)) != io.EOF || row["version"] != json.Number(strconv.Itoa(doc.Revision)) {
			return nil, errors.New("invalid record ID, payload or revision")
		}
		if t.protection.Enabled(module) {
			if _, err := t.protection.Decode(module, doc.ID, []byte(doc.Payload)); err != nil {
				return nil, err
			}
			for name, value := range row {
				if text, ok := value.(string); ok && t.protection.Protects(module, name) {
					row[name] = storedField(text)
				}
			}
		}
		rows[doc.ID] = row
	}
	return rows, nil
}

type registerEntry struct {
	Reference string `json:"reference"`
	Issued    string `json:"issuedAt"`
}

func seriesBuckets(scope, module, field string) (string, string, string) {
	return key("number-owners", scope, module, field), key("number-references", scope, module, field), key("number-counters", scope, module, field)
}
func decodeCounter(doc document) (int64, error) {
	n, err := strconv.ParseInt(doc.Payload, 10, 64)
	if err != nil || n < 1 || doc.Revision < 1 || doc.Revision > math.MaxInt32 || strconv.FormatInt(n, 10) != doc.Payload || !validPattern(doc.ID) {
		return 0, errUnsupported
	}
	return n, nil
}

// ReadNumberSeries returns record ID to reference ownership and the last
// allocated value per resolved pattern. Both unique directions must agree.
func ReadNumberSeries(tx app.Reader, module, field string) (map[string]string, map[string]int64, error) {
	t, err := numberReader(tx)
	if err != nil {
		return nil, nil, err
	}
	if !validNumberKey(module, field) {
		return nil, nil, errUnsupported
	}
	owners, references, counters := seriesBuckets(t.scope, module, field)
	assigned := map[string]string{}
	values := map[string]int64{}
	docs, err := t.scan(owners, "")
	if err != nil {
		return nil, nil, err
	}
	for _, doc := range docs {
		var entry registerEntry
		if doc.Revision != 1 || json.Unmarshal([]byte(doc.Payload), &entry) != nil || !validNumberKey(doc.ID, entry.Reference, entry.Issued) || assigned[doc.ID] != "" {
			return nil, nil, errUnsupported
		}
		assigned[doc.ID] = entry.Reference
	}
	reverse, err := t.scan(references, "")
	if err != nil {
		return nil, nil, err
	}
	if len(reverse) != len(assigned) {
		return nil, nil, errUnsupported
	}
	seen := map[string]bool{}
	for _, doc := range reverse {
		if doc.Revision != 1 || !validNumberKey(doc.ID, doc.Payload) || seen[doc.ID] || assigned[doc.Payload] != doc.ID {
			return nil, nil, errUnsupported
		}
		seen[doc.ID] = true
	}
	totals, err := t.scan(counters, "")
	if err != nil {
		return nil, nil, err
	}
	for _, doc := range totals {
		v, err := decodeCounter(doc)
		if err != nil || values[doc.ID] != 0 {
			return nil, nil, errUnsupported
		}
		values[doc.ID] = v
	}
	return assigned, values, nil
}

// RegisterNumber appends both unique mappings inside the caller's transaction.
// Ordinary record deletion can never address these private buckets.
func RegisterNumber(tx app.Tx, module, field, id, ref, now string) error {
	t, err := numberReader(tx)
	if err != nil {
		return err
	}
	if !validNumberKey(module, field, id, ref, now) {
		return errUnsupported
	}
	owners, references, _ := seriesBuckets(t.scope, module, field)
	for _, lookup := range [][2]string{{owners, id}, {references, ref}} {
		rows, err := t.scan(lookup[0], lookup[1])
		if err != nil {
			return err
		}
		if len(rows) > 0 {
			return app.ErrConflict
		}
	}
	b, err := json.Marshal(registerEntry{ref, now})
	if err != nil {
		return err
	}
	if err = t.change(owners, document{id, 1, string(b)}, 0, false); err != nil {
		return err
	}
	return t.change(references, document{ref, 1, id}, 0, false)
}

// Counter values are canonical decimal strings in document.Payload. The
// revision is an independent CAS token, never the numerical high-water mark.
func counter(t transaction, bucket, pattern string) (int64, int, error) {
	docs, err := t.scan(bucket, pattern)
	if err != nil {
		return 0, 0, err
	}
	if len(docs) == 0 {
		return 0, 0, nil
	}
	if len(docs) != 1 || docs[0].ID != pattern {
		return 0, 0, errUnsupported
	}
	value, err := decodeCounter(docs[0])
	return value, docs[0].Revision, err
}
func writeHigh(t transaction, bucket, pattern string, rev int, high int64) error {
	if rev >= math.MaxInt32 {
		return app.ErrConflict
	}
	return t.change(bucket, document{pattern, rev + 1, strconv.FormatInt(high, 10)}, rev, false)
}

// RaiseNumberCounter never rewinds a counter, including during backfill.
func RaiseNumberCounter(tx app.Tx, module, field, pattern string, high int64) error {
	t, err := numberReader(tx)
	if err != nil {
		return err
	}
	if !validNumberKey(module, field, pattern) || !validPattern(pattern) || high < 1 {
		return errUnsupported
	}
	_, _, bucket := seriesBuckets(t.scope, module, field)
	prior, rev, err := counter(t, bucket, pattern)
	if err != nil || high <= prior {
		return err
	}
	return writeHigh(t, bucket, pattern, rev, high)
}
func (t numberTransaction) Allocate(module, field, id, pattern, now string, n schema.Numbering) (string, error) {
	if !validNumberKey(module, field, id, pattern, now) || !validPattern(pattern) || n.Width < 0 || n.Width > 18 || n.Start < 0 {
		return "", errUnsupported
	}
	tx, err := numberReader(t)
	if err != nil {
		return "", err
	}
	_, _, bucket := seriesBuckets(tx.scope, module, field)
	high, rev, err := counter(tx, bucket, pattern)
	if err != nil {
		return "", err
	}
	if high == math.MaxInt64 || rev >= math.MaxInt32 {
		return "", app.ErrConflict
	}
	next := high + 1
	if rev == 0 {
		next = max(1, n.Start)
	}
	ref := strings.Replace(pattern, "{number}", fmt.Sprintf("%0*d", n.Width, next), 1)
	if err = RegisterNumber(t, module, field, id, ref, now); err != nil {
		return "", err
	}
	if err = writeHigh(tx, bucket, pattern, rev, next); err != nil {
		return "", err
	}
	return ref, nil
}

// As on PostgreSQL and SQLite, a missing or null part does not occupy a
// composite key. Comparing columns individually avoids delimiter collisions.
func sameKey(columns []string, a, b app.Record) bool {
	for _, k := range columns {
		if a[k] == nil || b[k] == nil || fmt.Sprint(a[k]) != fmt.Sprint(b[k]) {
			return false
		}
	}
	return len(columns) > 0
}
