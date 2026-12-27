package migration

import (
	"encoding/json"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"strings"
	"testing"
)

func TestCSVTemplatesRejectAmbiguousVersionsAndProtectedCells(t *testing.T) {
	no := false
	fields := map[string]schema.Field{
		"label": {Type: "string"}, "secretCode": {Type: "string"}, "price": {Type: "number", InList: &no},
		"internal": {Type: "text", Internal: true}, "approval": {Type: "string", Updatable: &no}, "restricted": {Type: "string", WritePermission: "private:update"},
	}
	m := app.Module{Module: schema.Module{Key: "item", ID: "itemId", Spec: schema.Spec{Fields: fields}}}
	row := legacyNumber{"a", 1, map[string]any{"itemId": "a", "version": "1"}}
	batch := csvBatch{template: true}
	var result FieldPlan
	if _, err := batch.corrections(&result, m, []legacyNumber{row}, "tenant A"); err == nil {
		t.Error("accepted ambiguous version string")
	}
	for _, version := range []any{float64(1), json.Number("1")} {
		row.Data["version"] = version
		if _, err := batch.corrections(&result, m, []legacyNumber{row}, "tenant A"); err != nil || result.Cells != 1 || !strings.Contains(result.Template, ",label,string,") {
			t.Fatal("wrong template", err)
		}
	}
	upload := csvBatch{input: []byte(strings.TrimSuffix(result.Template, "\r\n") + "change\r\n")}
	if _, err := upload.corrections(&result, m, []legacyNumber{row}, "tenant B"); err == nil {
		t.Error("accepted stale tenant")
	}
	row.Data["label"] = "valid"
	if _, err := upload.corrections(&result, m, []legacyNumber{row}, "tenant A"); err == nil {
		t.Error("overwrote valid cell")
	}
}

func TestCSVValuesAreStrict(t *testing.T) {
	for kind, values := range map[string][]string{
		"boolean": {"y", "1", "True", "false "}, "number": {"01", "+4", "1e3", "9.1234567890123456"}, "integer": {"1.0", "9007199254740992"}, "text": {" =SUM(1)", "-3", "@test", "\ufeff=cmd()"},
	} {
		for _, v := range values {
			if _, ok := typedCSV(v, kind); ok {
				t.Errorf("accepted ambiguous %q as %s", v, kind)
			}
		}
	}
}
