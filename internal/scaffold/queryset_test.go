package scaffold

import (
	"os"
	"testing"
)

func TestGeneratedQuerySet(t *testing.T) {
	if testing.Short() {
		t.Skip("compiles the generated analytics package twice")
	}
	contract := read(t, "../analytics/queryset_test.go")
	sqlTest := read(t, "../analytics/sql_report_test.go")
	data := read(t, "../analytics/testdata/reports.sql")
	expected := read(t, "../analytics/testdata/report-results.json")
	startProject(t)
	if err := os.MkdirAll("internal/analytics/testdata", 0755); err != nil {
		t.Fatal(err)
	}
	write(t, "internal/analytics/testdata/reports.sql", data)
	write(t, "internal/analytics/testdata/report-results.json", expected)
	write(t, "internal/analytics/project_sql_test.go", sqlTest)
	const source = "internal/analytics/queryset.go"
	const authored = "internal/analytics/project_query_test.go"
	write(t, authored, contract)
	check := func() {
		t.Helper()
		if read(t, authored) != contract {
			t.Fatal("changed authored query tests")
		}
		result := runQualityTests(t, "./internal/analytics", "")
		mustContain(t, result, "--- PASS: TestQuerySet ", "--- PASS: TestQuerySetAggregateAndHaving ", "--- PASS: TestSQLReport ")
	}
	check()
	// The previous runtime contained analytics without queryset.go.
	if err := os.Remove(source); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove("internal/analytics/sql_report.go"); err != nil {
		t.Fatal(err)
	}
	run(t, true, "upgrade", "--dry-run")
	if _, err := os.Stat(source); !os.IsNotExist(err) {
		t.Fatal("preview wrote the missing runtime")
	}
	run(t, true, "upgrade", "--allow-dirty")
	run(t, true, "generate")
	run(t, true, "doctor")
	check()
}
