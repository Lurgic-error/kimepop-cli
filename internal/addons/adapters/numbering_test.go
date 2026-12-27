package adapters

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"math"
	"sync"
	"testing"
	"time"
)

func numberFixture(t *testing.T) SQL {
	t.Helper()
	db, err := sql.Open("sqlite", t.TempDir()+"/test.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	db.SetMaxOpenConns(1)
	if err = Install(t.Context(), db, "mysql"); err != nil {
		t.Fatal(err)
	}
	return SQL{DB: db, Engine: "mysql", Scope: "service"}
}

func TestDocumentNumberingSupport(t *testing.T) {
	m := schema.Module{Spec: schema.Spec{Fields: map[string]schema.Field{"reference": {Type: "sequence", Numbering: &schema.Numbering{Format: "I-{number}"}}}}}
	for _, engine := range []string{"mysql", "mongodb", "sqlserver", "oracle", "postgres", "mariadb", "unknown"} {
		if (ValidateDocument(m, engine) == nil) != (engine == "mysql" || engine == "mongodb") {
			t.Fatalf("wrong capability for %q", engine)
		}
	}
	if ValidateDocument(m) == nil {
		t.Fatal("numbering allowed without engine")
	}
	m.Files = true
	if ValidateDocument(m, "mysql") != nil || ValidateDocument(m, "oracle") == nil {
		t.Fatal("file support requires a managed document transaction")
	}
	m.Files = false
	m.Fields["secret"] = schema.Field{Type: "encrypted"}
	if ValidateDocument(m, "mongodb") != nil || ValidateDocument(m, "mysql") != nil {
		t.Fatal("managed numbering cannot coexist with field protection")
	}
	m.Fields["secret"] = schema.Field{Type: "encrypted", ExactMatch: true}
	if ValidateDocument(m, "mongodb") == nil || ValidateDocument(m, "mysql") == nil {
		t.Fatal("numbering bypassed encrypted search restrictions")
	}
}

func TestDocumentNumberSeries(t *testing.T) {
	repo := numberFixture(t)
	ctx := t.Context()
	rollback := errors.New("rollback")
	const pattern, now = "INV-{number}", "2026-10-01T00:00:00Z"
	run := func(want error, fn func(app.Tx) error) {
		t.Helper()
		if err := repo.Transaction(ctx, fn); !errors.Is(err, want) {
			t.Fatalf("got %v, want %v", err, want)
		}
	}
	alloc := func(id, expected string, abort bool) func(app.Tx) error {
		return func(tx app.Tx) error {
			ref, err := tx.(app.NumberAllocator).Allocate("bill", "ref", id, pattern, now, schema.Numbering{Width: 4, Start: 12})
			if err != nil {
				return err
			}
			if ref != expected {
				t.Fatalf("got %q, want %q", ref, expected)
			}
			if abort {
				return rollback
			}
			return nil
		}
	}
	run(rollback, alloc("one", "INV-0012", true))
	run(nil, alloc("one", "INV-0012", false))
	run(app.ErrConflict, alloc("one", "", false))
	run(app.ErrConflict, func(tx app.Tx) error { return RegisterNumber(tx, "bill", "ref", "other", "INV-0012", now) })
	run(nil, alloc("two", "INV-0013", false))
	run(nil, func(tx app.Tx) error {
		if err := RaiseNumberCounter(tx, "bill", "ref", pattern, 9007199254740993); err != nil {
			return err
		}
		if err := RaiseNumberCounter(tx, "bill", "ref", pattern, 2); err != nil {
			return err
		}
		return tx.Save("bill", "three", 1, app.Record{"version": 1, "amount": json.Number("9007199254740993")})
	})
	run(nil, alloc("three", "INV-9007199254740994", false))
	run(nil, func(tx app.Tx) error { return tx.Delete("bill", "three", 1) })
	run(app.ErrConflict, func(tx app.Tx) error { return RegisterNumber(tx, "bill", "ref", "three", "changed", now) })
	if err := repo.Preview(ctx, func(reader app.Reader) error {
		if _, ok := reader.(app.Tx); ok {
			t.Fatal("preview exposes writes")
		}
		rows, counters, err := ReadNumberSeries(reader, "bill", "ref")
		if err != nil {
			return err
		}
		if len(rows) != 3 || rows["three"] != "INV-9007199254740994" || counters[pattern] != 9007199254740994 {
			t.Fatal("register or counter lost precision")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	repo.Scope = "other"
	run(nil, alloc("one", "INV-0012", false))
	run(nil, func(tx app.Tx) error { return RaiseNumberCounter(tx, "bill", "ref", pattern, math.MaxInt64) })
	run(app.ErrConflict, alloc("two", "", false))
}

func TestDocumentNumberRecords(t *testing.T) {
	repo := numberFixture(t)
	err := repo.Transaction(t.Context(), func(tx app.Tx) error {
		return tx.Save("order", "id", 1, app.Record{"version": 1, "amount": json.Number("9007199254740993")})
	})
	if err != nil {
		t.Fatal(err)
	}
	check := func(reader app.Reader) error {
		records, err := NumberRecords(reader, "order")
		if err != nil {
			return err
		}
		if records["id"]["amount"] != json.Number("9007199254740993") {
			t.Fatal("rounded legacy number")
		}
		return nil
	}
	if err = repo.Preview(t.Context(), check); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.DB.Exec("UPDATE kp_documents SET revision=2"); err != nil {
		t.Fatal(err)
	}
	if repo.Preview(t.Context(), check) == nil {
		t.Fatal("accepted mismatched document revision")
	}
}

func TestDocumentNumberConcurrency(t *testing.T) {
	repo := numberFixture(t)
	seriesContract(t, repo)
}
func seriesContract(t *testing.T, repo app.Repository) {
	t.Helper()
	const total = 8
	var wg sync.WaitGroup
	errs := make(chan error, total)
	for i := range total {
		wg.Go(func() {
			errs <- repo.Transaction(t.Context(), func(tx app.Tx) error {
				_, err := tx.(app.NumberAllocator).Allocate("invoice", "ref", fmt.Sprint(i), "N-{number}", "now", schema.Numbering{})
				return err
			})
		})
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := repo.Transaction(t.Context(), func(tx app.Tx) error {
		owners, high, err := ReadNumberSeries(tx, "invoice", "ref")
		if err != nil {
			return err
		}
		if len(owners) != total || high["N-{number}"] != total {
			t.Fatal("duplicate or gap")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// Corruption tests supply precisely the documents the storage boundary would
// return, including impossible-to-create duplicates from an invalid restore.
type damagedDocuments struct {
	storage
	docs map[string][]document
}

func (d damagedDocuments) scan(bucket, id string) ([]document, error) { return d.docs[bucket], nil }

func TestDocumentNumberPreviewCorruption(t *testing.T) {
	rows := damagedDocuments{docs: map[string][]document{}}
	tx := transaction{storage: rows, scope: "isolated"}
	reader := numberPreview{Reader: tx}
	good := document{ID: "A", Revision: 1, Payload: `{"version":1}`}
	for _, docs := range [][]document{
		{good, good},
		{{ID: "B", Revision: 2, Payload: good.Payload}},
		{{ID: "B", Revision: 1, Payload: `{"version":1.0}`}},
		{{ID: "B", Revision: 1, Payload: `{"version":"1"}`}},
		{{ID: "B", Revision: 1, Payload: `{"version":1} {}`}},
		{{ID: "", Revision: 1, Payload: good.Payload}},
	} {
		rows.docs[tx.bucket("invoice")] = docs
		if _, err := NumberRecords(reader, "invoice"); err == nil {
			t.Fatal("accepted inconsistent record")
		}
	}
	docs := make([]document, 10001)
	for i := range docs {
		docs[i] = document{ID: fmt.Sprint(i), Revision: 1, Payload: good.Payload}
	}
	rows.docs[tx.bucket("invoice")] = docs
	if _, err := NumberRecords(reader, "invoice"); err == nil {
		t.Fatal("unbounded migration")
	}
	rows.docs[tx.bucket("invoice")] = docs[:10000]
	if _, err := NumberRecords(reader, "invoice"); err != nil {
		t.Fatal(err)
	}
	owners, refs, series := seriesBuckets(tx.scope, "invoice", "ref")
	for _, v := range []string{"", "00", "0", "-1", "12.0", "04", "1e3", "9223372036854775808"} {
		rows.docs[series] = []document{{ID: "{number}", Revision: 1, Payload: v}}
		if _, _, err := ReadNumberSeries(reader, "invoice", "ref"); err == nil {
			t.Fatal("invalid persisted counter accepted")
		}
	}
	delete(rows.docs, series)
	rows.docs[owners] = []document{{ID: "record", Revision: 1, Payload: `{"reference":"A","issuedAt":"now"}`}}
	if _, _, err := ReadNumberSeries(reader, "invoice", "ref"); err == nil {
		t.Fatal("missing reverse mapping")
	}
	rows.docs[refs] = []document{{ID: "A", Revision: 1, Payload: "different"}}
	if _, _, err := ReadNumberSeries(reader, "invoice", "ref"); err == nil {
		t.Fatal("counterfeit reverse mapping")
	}
}

func TestDocumentNumberLifecyclePatterns(t *testing.T) {
	repo := numberFixture(t)
	err := repo.Transaction(t.Context(), func(tx app.Tx) error {
		n := schema.Numbering{Format: "{scope}-{fiscalYear}-{number}", Width: 4, FiscalMonth: 7, Scope: "branch", Gapless: true, ReserveUntil: "posted", VoidOn: "cancelled"}
		for i, fixture := range []struct {
			branch string
			month  time.Month
			ref    string
		}{
			{"A", 6, "A-2025-0001"}, {"A", 7, "A-2026-0001"}, {"B", 7, "B-2026-0001"}, {"A", 8, "A-2026-0002"},
		} {
			now := time.Date(2026, fixture.month, 1, 0, 0, 0, 0, time.UTC)
			pattern, err := n.Pattern(now, app.Record{"branch": fixture.branch})
			if err != nil {
				return err
			}
			ref, err := tx.(app.NumberAllocator).Allocate("invoice", "ref", fmt.Sprint(i), pattern, now.Format(time.RFC3339), n)
			if err != nil {
				return err
			}
			if ref != fixture.ref {
				t.Fatalf("unexpected sequence %s", ref)
			}
		}
		owners, counters, err := ReadNumberSeries(tx, "invoice", "ref")
		if len(owners) != 4 || len(counters) != 3 {
			t.Fatal("failed partitioning by fiscal year and scope")
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}
