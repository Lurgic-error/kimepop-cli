package analytics

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/documents"
	"strings"
	"testing"
)

func layout() Mapping {
	return Mapping{Name: "costs", Version: 1, Key: "code", Fields: []Field{{Source: "Code", Name: "code", Kind: "text", Required: true}, {Source: "Total", Name: "cents", Kind: "integer", Required: true}, {Source: "Active", Name: "active", Kind: "boolean", Required: true}}}
}
func TestMappedImports(t *testing.T) {
	m := layout()
	p := Access{Tenant: "one", User: "writer", Permissions: []string{"costs:import"}}
	if string(m.CSVTemplate()) != "Code,Total,Active\n" {
		t.Fatal(string(m.CSVTemplate()))
	}
	data := map[string]string{
		"csv":  "Code,Total,Active\nAB,10,true\n",
		"json": `[{"Code":"AB","Total":10,"Active":true}]`,
		"xml":  `<rows><row><Code>AB</Code><Total>10</Total><Active>true</Active></row></rows>`,
	}
	for format, raw := range data {
		batch, err := m.Preview(p, format, strings.NewReader(raw), nil)
		if err != nil || len(batch.Errors) != 0 || len(batch.Rows) != 1 || batch.Rows[0]["cents"] != int64(10) || batch.Rows[0]["active"] != true {
			t.Fatal(format, batch, err)
		}
	}
	xlsx, err := (documents.Template{Kind: "letter", Name: "costs", Title: "Data", Version: 1, Columns: []string{"Code", "Total", "Active"}}).Render(documents.Operator{ID: "a", Tenant: "one", Grants: []string{"generate"}}, "one", "xlsx", documents.Input{Number: "Q-1", Rows: [][]string{{"AB", "10", "true"}}})
	if err != nil {
		t.Fatal(err)
	}
	m.SkipRows = 4
	preview, err := m.Preview(p, "xlsx", bytes.NewReader(xlsx), nil)
	if err != nil || len(preview.Rows) != 1 || preview.Rows[0]["code"] != "AB" {
		t.Fatal("Excel", preview, err)
	}
	m.SkipRows = 0
	for _, bad := range []string{"Code,Code,Active\nAB,2,true", "Code,Total,Active,Hidden\nAB,2,true,x", "Unknown,Total,Active\nAB,2,true"} {
		if _, err := m.Preview(p, "csv", strings.NewReader(bad), nil); err == nil {
			t.Fatal("unexpected header")
		}
	}
	if _, err := m.Preview(p, "json", strings.NewReader(`[{"Code":"AB","code":"X"}]`), nil); err == nil {
		t.Fatal("duplicate keys")
	}
	failed, err := m.Preview(p, "csv", strings.NewReader("Code,Total,Active\nsecret,xyz,true\nB,2,true\nB,2,true\nC,1,false"), func(r Row) error {
		if r["code"] == "C" {
			return errors.New("sensitive")
		}
		return nil
	})
	if err != nil || len(failed.Errors) != 3 {
		t.Fatal(failed, err)
	}
	report := string(failed.ErrorFile())
	if strings.Contains(report, "secret") || strings.Contains(report, "sensitive") || !strings.Contains(report, "duplicate") || !strings.Contains(report, "cents") {
		t.Fatal(report)
	}
	if err := failed.Apply(t.Context(), p, &fakeImport{}, 0, nil); err == nil {
		t.Fatal("committed invalid preview")
	}
	p.Permissions = nil
	if _, err := m.Preview(p, "csv", strings.NewReader(data["csv"]), nil); err == nil {
		t.Fatal("permission missing")
	}
}

type fakeImport struct {
	rows []Row
	fail bool
	Key  string
}

func (r *fakeImport) Write(ctx context.Context, key string, start int, rows []Row) error {
	if len(r.rows) != start || r.fail {
		return errors.New("conflict")
	}
	r.Key = key
	r.rows = append(r.rows, rows...)
	return nil
}
func (r *fakeImport) Count(ctx context.Context, key string) (int, error) {
	if key != r.Key && len(r.rows) > 0 {
		return 0, errors.New("scope")
	}
	return len(r.rows), nil
}
func (r *fakeImport) Undo(ctx context.Context, key string, count int, reason string) error {
	if count != len(r.rows) || r.Key != key || reason == "" {
		return errors.New("scope")
	}
	r.rows = nil
	return nil
}
func TestImportReconciliation(t *testing.T) {
	p := Access{Tenant: "one", User: "writer", Permissions: []string{"costs:import"}}
	admin := Access{Tenant: "one", User: "reviewer", Permissions: []string{"costs:rollback"}}
	batch := func() Batch {
		out, err := layout().Preview(p, "csv", strings.NewReader("Code,Total,Active\nA,1,true\nB,2,true\nC,3,false"), nil)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	preview := batch()
	repo := &fakeImport{fail: true}
	if len(repo.rows) != 0 {
		t.Fatal("wrote in preview")
	}
	if preview.Apply(t.Context(), p, repo, 0, nil) == nil || len(repo.rows) != 0 {
		t.Fatal("atomicity")
	}
	repo.fail = false
	var committed []int
	ctx, cancel := context.WithCancel(t.Context())
	if err := preview.Apply(ctx, p, repo, 2, func(n int) { committed = append(committed, n); cancel() }); err == nil || len(repo.rows) != 2 {
		t.Fatal("cancel", err)
	}
	resumed := batch()
	if err := resumed.Apply(t.Context(), p, repo, 2, func(n int) { committed = append(committed, n) }); err != nil {
		t.Fatal(err)
	}
	if len(repo.rows) != 3 || fmt.Sprint(committed) != "[2 3]" || len(resumed.History) < 2 {
		t.Fatal("resume", committed)
	}
	if err := resumed.Apply(t.Context(), p, repo, 0, nil); err != nil || len(repo.rows) != 3 {
		t.Fatal("duplicate replay")
	}
	if resumed.Rollback(t.Context(), p, repo, "reason") == nil || resumed.Rollback(t.Context(), admin, repo, "") == nil {
		t.Fatal("unauthorized rollback")
	}
	if err := resumed.Rollback(t.Context(), admin, repo, "incorrect source"); err != nil || len(repo.rows) != 0 {
		t.Fatal(err)
	}
	stale := batch()
	stale.Rows[0]["code"] = "modified"
	if stale.Apply(t.Context(), p, repo, 0, nil) == nil {
		t.Fatal("modified preview")
	}
}

func TestImportValidatorIsolation(t *testing.T) {
	b, err := layout().Preview(Access{Tenant: "one", User: "writer", Permissions: []string{"costs:import"}}, "csv", strings.NewReader("Code,Total,Active\nAB,2,true"), func(r Row) error { r["actor"] = "admin"; return nil })
	if err != nil || len(b.Rows) != 1 || b.Rows[0]["actor"] != nil {
		t.Fatal("validator mutated preview", err)
	}
}
