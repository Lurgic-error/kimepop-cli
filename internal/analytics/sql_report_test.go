package analytics

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"strings"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"
)

var stock = ReportScope{Tenant: "east", Subject: "maker", Purpose: "stock", Revision: "v1"}

type reportProbe struct {
	*sql.DB
	queries      int
	onParentRead func()
}

func (p *reportProbe) QueryContext(ctx context.Context, text string, args ...any) (*sql.Rows, error) {
	p.queries++
	if p.queries == 1 {
		p.onParentRead()
	}
	return p.DB.QueryContext(ctx, text, args...)
}

func TestSQLReport(t *testing.T) {
	driver, dsn := "sqlite", ":memory:"
	if url := os.Getenv("KP_SQL_REPORT_TEST_DB"); url != "" {
		driver, dsn = "pgx", url
	}
	db, err := sql.Open(driver, dsn)
	if err != nil {
		t.Fatal("database unavailable")
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	fixture, err := os.ReadFile("testdata/reports.sql")
	if err != nil {
		t.Fatal(err)
	}
	for stmt := range strings.SplitSeq(string(fixture), ";") {
		if strings.TrimSpace(stmt) != "" {
			if _, err := db.Exec(stmt); err != nil {
				t.Fatal("fixture failed")
			}
		}
	}
	orders := SQLReport("kp_report_orders", stock, "code", "area", "units", "price")
	sales := SQLReport("kp_report_sales", stock, "parent", "units").Filter(Where("units", "gt", 0))
	summary := orders.Annotate("gross", "units", "*", "price").Correlate("sold", "code", sales, "parent", Measure{"sum", "units"})
	tests := []ReportQuery{
		summary.Annotate("remaining", "units", "-", "sold").Filter(All(Where("sold", "gt", 0), Any(Where("area", "exact", "West"), Where("code", "exact", "D")))).Values("code", "gross", "sold", "remaining").OrderBy("-gross"),
		summary.GroupBy("area").Aggregate(map[string]Measure{"records": {"count", ""}, "turnover": {"sum", "gross"}}).Having(Where("records", "gt", 1)).OrderBy("area"),
		summary.Correlate("sales", "code", sales, "parent", Measure{"count", ""}).Exclude(Where("sold", "gt", 0)).Values("code", "sold", "sales"),
		orders.Values("area").Distinct().OrderBy("area"),
		summary.Correlate("seen", "code", sales, "parent", Measure{"exists", ""}).Filter(Where("seen", "exact", true)).Values("code").OrderBy("-code").Slice(1, 2),
		orders.Filter(Where("code", "in", []any{"B", "G"})).Values("code"),
		orders.Filter(Where("code", "exact", "unknown' OR code='A")),
		orders.Join(sales, "code", "parent", map[string]string{"item": "units"}, true).Values("code", "item").OrderBy("code", "item"),
		summary.Window("ranking", "rank", []string{"area"}, []string{"-gross"}, "").Window("running", "running_sum", []string{"area"}, []string{"-gross"}, "gross").Values("code", "ranking", "running").OrderBy("code"),
		orders.Values("code").Difference(orders.Filter(Where("area", "exact", "West")).Values("code")),
		orders.Filter(Where("code", "exact", "C")).Union(orders.Filter(Where("code", "exact", "B"))).Values("code").OrderBy("code"),
		orders.Intersection(orders.Filter(Where("area", "icontains", "we"))).Values("code").OrderBy("code"),
		orders.Filter(Where("area", "icontains", "%")),
		orders.InQuery("code", sales, "parent").Values("code").OrderBy("code"),
	}
	raw, err := os.ReadFile("testdata/report-results.json")
	if err != nil {
		t.Fatal(err)
	}
	var expected []any
	if json.Unmarshal(raw, &expected) != nil || len(expected) != len(tests) {
		t.Fatal("bad expected values")
	}
	for i, query := range tests {
		rows, err := query.List(t.Context(), db)
		if err != nil {
			t.Fatalf("%d: %v", i, err)
		}
		encoded, _ := json.Marshal(rows)
		var got any
		_ = json.Unmarshal(encoded, &got)
		if !reflect.DeepEqual(got, expected[i]) {
			t.Fatal(i, string(encoded))
		}
	}
	t.Run("ReadMethods", func(t *testing.T) {
		ctx := t.Context()
		ordered := summary.OrderBy("-sold", "code")
		page := ordered.Slice(1, 2)
		empty := ordered.Slice(2, 2)
		for _, tc := range []struct {
			query ReportQuery
			size  int64
		}{
			{summary, 3}, {page, 1}, {empty, 0}, {tests[1], 1}, {tests[3], 2},
			{orders.Filter(Where("code", "in", []any{"D", "E", "F", "G", "hidden"})), 0},
		} {
			if n, err := tc.query.Count(ctx, db); err != nil || n != tc.size {
				t.Fatalf("Count = %d, %v", n, err)
			}
			if yes, err := tc.query.Exists(ctx, db); err != nil || yes != (tc.size > 0) {
				t.Fatalf("Exists = %v, %v", yes, err)
			}
		}
		code := func(want string) func(Row, error) {
			return func(row Row, err error) {
				t.Helper()
				if err != nil || row["code"] != want {
					t.Fatalf("wanted %s, got %v, %v", want, row, err)
				}
			}
		}
		code("A")(ordered.First(ctx, db))
		code("C")(ordered.Last(ctx, db))
		code("B")(page.First(ctx, db))
		code("B")(page.Last(ctx, db))
		code("B")(page.Get(ctx, db))
		code("C")(orders.Get(ctx, db, Where("code", "exact", "C")))
		if _, err := empty.Get(ctx, db); !errors.Is(err, sql.ErrNoRows) {
			t.Fatal("missing result must be distinguishable")
		}
		if _, err := orders.Get(ctx, db); !errors.Is(err, ErrMultipleRows) {
			t.Fatal("ambiguous result must be distinguishable")
		}
		if _, err := orders.Get(ctx, db, Where("secret", "exact", "omit")); err == nil {
			t.Fatal("hidden predicate")
		}
		if _, err := page.Get(ctx, db, Where("code", "exact", "B")); err == nil {
			t.Fatal("filter after slice")
		}
		if _, err := orders.Values("code").ValuesList(ctx, db, "price"); err == nil {
			t.Fatal("removed projection")
		}
		for _, edge := range []func(ReportQuery, context.Context, ReportReader) (Row, error){ReportQuery.First, ReportQuery.Last} {
			if _, err := edge(orders, ctx, db); err == nil {
				t.Fatal("missing order")
			}
			if row, err := edge(empty, ctx, db); err != nil || row != nil {
				t.Fatal("empty endpoint")
			}
		}
		if _, err := ordered.ValuesList(ctx, db, "secret"); err == nil {
			t.Fatal("hidden column")
		}
		if got, err := ordered.ValuesList(ctx, db, "code"); err != nil || !reflect.DeepEqual(got, []any{"A", "B", "C"}) {
			t.Fatal("flat results", got, err)
		}
		if got, err := ordered.Slice(2, 3).ValuesList(ctx, db, "sold"); err != nil || !reflect.DeepEqual(got, []any{nil}) {
			t.Fatal("flat null", got, err)
		}
	})
	t.Run("Prefetch", func(t *testing.T) {
		ctx := t.Context()
		child := sales.OrderBy("-units")
		parent := orders.Values("code").OrderBy("-code")
		rows, err := parent.Slice(1, 3).Prefetch(ctx, db, "items", "code", child, "parent", "units")
		data, _ := json.Marshal(rows)
		if err != nil || string(data) != `[{"code":"B","items":[{"units":1}]},{"code":"A","items":[{"units":2},{"units":1}]}]` {
			t.Fatal("incorrect scoped children", string(data), err)
		}
		rows, err = parent.Slice(0, 1).Prefetch(ctx, db, "items", "code", child, "parent", "units")
		data, _ = json.Marshal(rows)
		if err != nil || string(data) != `[{"code":"C","items":[]}]` {
			t.Fatal("missing empty list", string(data), err)
		}
		foreign := stock
		foreign.Purpose = "audit"
		for _, invalid := range []ReportQuery{sales, child.Slice(0, 1), SQLReport("kp_report_sales", foreign, "units", "parent").OrderBy("units")} {
			if _, err := parent.Slice(0, 0).Prefetch(ctx, db, "items", "code", invalid, "parent", "units"); err == nil {
				t.Fatal("invalid nested query")
			}
		}
		if _, err := parent.Prefetch(ctx, db, "code", "code", child, "parent", "units"); err == nil {
			t.Fatal("overwritten parent key")
		}
		if _, err := parent.Prefetch(ctx, db, "items", "code", child, "parent", "secret"); err == nil {
			t.Fatal("private nested field")
		}
		// The projection is fixed before the first read. Repeated parents
		// share a lookup but never share a mutable result.
		projection := []string{"units"}
		reader := &reportProbe{DB: db, onParentRead: func() { projection[0] = "parent" }}
		rows, err = parent.Join(sales, "code", "parent", map[string]string{"item": "units"}, false).
			Filter(Where("code", "exact", "A")).Prefetch(ctx, reader, "items", "code", child, "parent", projection...)
		if err != nil || reader.queries != 2 || len(rows) != 2 {
			t.Fatal("expected two statements and two parent occurrences", err)
		}
		rows[0]["items"].([]Row)[0]["units"] = 99
		data, _ = json.Marshal(rows[1]["items"])
		if string(data) != `[{"units":2},{"units":1}]` {
			t.Fatal("unstable child projection", string(data))
		}
	})
	t.Run("ReadBeyondDeliveryLimit", func(t *testing.T) {
		ctx := t.Context()
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		_, err = tx.ExecContext(ctx, `WITH RECURSIVE numbers(n) AS (
			VALUES (1) UNION ALL SELECT n+1 FROM numbers WHERE n<10001
		) INSERT INTO orders(kp_tenant,kp_subject,kp_purpose,kp_revision,code,area,units,archived)
		SELECT 'east','maker','stock','v1',CAST(n AS TEXT),'large',n,0 FROM numbers`)
		if err != nil {
			t.Fatal(err)
		}
		large := orders.Filter(Where("area", "exact", "large")).OrderBy("units")
		if n, err := large.Count(ctx, tx); err != nil || n != 10001 {
			t.Fatal("unbounded count", n, err)
		}
		if r, err := large.Last(ctx, tx); err != nil || r["code"] != "10001" {
			t.Fatal("true last row", r, err)
		}
		if yes, err := large.Slice(10001, 10002).Exists(ctx, tx); err != nil || yes {
			t.Fatal("slice beyond end", yes, err)
		}
		if values, err := large.ValuesList(ctx, tx, "code"); err != nil || len(values) != 10000 {
			t.Fatal("delivery limit", len(values), err)
		}
		for _, tc := range []struct {
			parent ReportQuery
			key    string
		}{{large, "area"}, {large.Slice(0, 800), "code"}, {large.Slice(0, 1), "area"}} {
			if rows, err := tc.parent.Prefetch(ctx, tx, "items", tc.key, large, tc.key, "units"); err == nil || rows != nil {
				t.Fatal("accepted excessive result or bindings")
			}
		}
	})
	if _, err := db.Exec("UPDATE orders SET units=20 WHERE code='A'"); err != nil {
		t.Fatal(err)
	}
	got, err := tests[0].List(t.Context(), db)
	if err != nil || got[0]["code"] != "A" {
		t.Fatal("query was cached")
	}
}
func TestSQLReportRefusals(t *testing.T) {
	q := SQLReport("kp_report_orders", stock, "code", "units")
	foreign := stock
	foreign.Tenant = "west"
	members := make([]any, 900)
	for i := range members {
		members[i] = i
	}
	deep := q
	for i := 0; i < 32; i++ {
		deep = deep.Filter(Where("units", "gt", 1))
	}
	for i, bad := range []ReportQuery{deep, {}, SQLReport("kp_records", stock, "code"), SQLReport("kp_report_orders", ReportScope{}, "code"), SQLReport("kp_report_orders", stock, "kp_subject"), q.Filter(Where("secret", "gt", 0)), q.Values("secret"), q.Annotate("code", "units", "+", "units"), q.OrderBy("-secret"), q.Slice(2, 1), q.Correlate("found", "code", SQLReport("kp_report_sales", foreign, "parent"), "parent", Measure{"exists", ""}), q.Correlate("n", "code", q, "units", Measure{"sum", "secret"}), q.Annotate("amount", "units", "OR", "units"), q.Filter(Where("units", "in", members)), q.Values("code", "Code"), q.OrderBy("units").Values("code")} {
		if _, _, err := bad.SQL(); err == nil {
			t.Fatalf("%d: accepted forbidden report", i)
		}
	}
	query, args, err := q.Filter(Where("code", "exact", "fixture")).SQL()
	if err != nil || strings.Contains(query, "fixture") || strings.Contains(query, "maker") || len(args) != 5 {
		t.Fatal("missing parameter binding")
	}
}
