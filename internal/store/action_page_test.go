package store_test

import (
	"reflect"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestActionPagesSQLite(t *testing.T)   { actionPages(t, "sqlite", ":memory:") }
func TestActionPagesPostgres(t *testing.T) { postgresContract(t, actionPages) }

func actionPages(t *testing.T, driver, dsn string) {
	var m app.Module
	m.Key, m.ID = "asset", "assetId"
	m.Fields = map[string]schema.Field{"active": {Type: "boolean"}, "secret": {Type: "string", InputOnly: true}}
	m.Authorize = func(actor app.Record, action string, row app.Record) bool {
		return action == "find" && actor["group"] == row["group"]
	}
	db, err := store.Open(t.Context(), driver, dsn, []app.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	err = db.Transaction(t.Context(), func(tx app.Tx) error {
		for i, id := range []string{"a", "b", "c", "d", "e", "f", "g", "h", "i"} {
			group := "local"
			if i%2 != 0 {
				group = "hidden"
			}
			if err := tx.Save("asset", id, 1, app.Record{"assetId": id, "isArchived": id == "e", "active": id != "i", "group": group, "secret": "private"}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var query app.Module
	query.Key = "summary"
	query.Authorize = func(app.Record, string, app.Record) bool { return true }
	query.CustomActions = map[string]schema.Action{"report": {Target: "query", Uses: []string{"asset"}}}
	query.Hooks = map[string]app.ActionHook{"report": func(c *app.ActionContext) error {
		ids := func(rows []app.Record) []string {
			result := []string{}
			for _, r := range rows {
				if _, exists := r["secret"]; exists {
					t.Error("input-only field exposed")
				}
				result = append(result, r["assetId"].(string))
			}
			return result
		}
		filters := map[string]string{"active": "true"}
		rows, err := c.List("asset", filters)
		if err != nil || !reflect.DeepEqual(ids(rows), []string{"a", "c", "g"}) {
			t.Errorf("boolean filter returned %v, %v", ids(rows), err)
		}
		if _, err = c.List("asset", map[string]string{"active": "yes"}); err == nil {
			t.Error("invalid boolean filter accepted")
		}
		for _, tc := range []struct {
			page     int
			expected []string
			next     bool
		}{{1, []string{"a", "c"}, true}, {2, []string{"g"}, false}, {3, []string{}, false}} {
			rows, next, err := c.ListPage("asset", filters, tc.page, 2)
			if err != nil || next != tc.next || !reflect.DeepEqual(ids(rows), tc.expected) {
				t.Errorf("page %d got %v next=%v err=%v", tc.page, ids(rows), next, err)
			}
		}
		for _, bad := range []struct {
			key         string
			filter      map[string]string
			page, limit int
		}{
			{"other", nil, 1, 1}, {"asset", map[string]string{"secret": "x"}, 1, 1}, {"asset", nil, 0, 2}, {"asset", nil, 1, 101}, {"asset", nil, 1, 0}, {"asset", nil, 1000001, 1},
		} {
			if _, _, err := c.ListPage(bad.key, bad.filter, bad.page, bad.limit); err == nil {
				t.Error("unsafe page accepted")
			}
		}
		c.Data = ids(rows)
		return nil
	}}
	svc := app.New(db, []app.Module{m, query}, app.Auth{})
	_, _, err = svc.Execute(t.Context(), app.Request{Module: query, Actor: app.Record{"group": "local"}, Route: schema.Route{Action: "report"}, Items: []app.Record{{}}})
	if err != nil {
		t.Fatal(err)
	}
}
