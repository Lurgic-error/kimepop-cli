package core

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type pagingRows struct {
	app.Tx
	visited int
}

func (s *pagingRows) Transaction(_ context.Context, fn func(app.Tx) error) error { return fn(s) }
func (s *pagingRows) Visit(_ string, _ app.Query, yield func(Record) bool) error {
	for i := 1; i <= 10; i++ {
		s.visited++
		if !yield(Record{"itemId": strconv.Itoa(i), "secret": "private", "visible": i%2 == 0 && i < 10}) {
			break
		}
	}
	return nil
}

func TestVisibleListPaging(t *testing.T) {
	var m Module
	m.Key, m.ID, m.Path = "item", "itemId", "/api/v1/items"
	m.Display = []string{"itemId"}
	m.Fields = map[string]schema.Field{"secret": {InputOnly: true}}
	m.Authorize = func(_ Record, action string, row Record) bool { return action == "find" && row["visible"] == true }
	m.Routes = []schema.Route{{Action: "list", Method: "GET", Path: m.Path, Permission: "item:read"}}
	for _, tc := range []struct {
		pref         string
		page, visits int
		ids          []string
		next, exact  bool
	}{
		{"", 1, 10, []string{"2", "4"}, true, true},
		{"count=none", 1, 6, []string{"2", "4"}, true, false},
		{"count=none", 2, 10, []string{"6", "8"}, false, false},
		{"count=none", 3, 10, []string{}, false, false},
		{"count=exact", 1, 10, []string{"2", "4"}, true, true},
		{"other=count=none", 1, 10, []string{"2", "4"}, true, true},
	} {
		rows := new(pagingRows)
		h := Handler(rows, []Module{m}, Auth{Dev: true}, nil)
		r := httptest.NewRequest("GET", m.Path+"?limit=2&page="+strconv.Itoa(tc.page), nil)
		if tc.pref != "" {
			r.Header.Set("Prefer", tc.pref)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		var response struct {
			Data []Record
			Meta Record
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &response) != nil || response.Data == nil {
			t.Fatalf("list returned %d", w.Code)
		}
		want := Record{"limit": 2.0, "page": float64(tc.page), "hasNext": tc.next, "hasPrev": tc.page > 1}
		if tc.exact {
			want["total"] = 4.0
			want["pages"] = 2.0
		}
		ids := []string{}
		for _, row := range response.Data {
			if _, leak := row["secret"]; leak {
				t.Fatal("input-only data leaked")
			}
			ids = append(ids, row["itemId"].(string))
		}
		if rows.visited != tc.visits || !reflect.DeepEqual(ids, tc.ids) || !reflect.DeepEqual(response.Meta, want) {
			t.Errorf("preference %q page %d: scanned %d, ids %v metadata %v", tc.pref, tc.page, rows.visited, ids, response.Meta)
		}
		applied := w.Header().Get("Preference-Applied")
		if (tc.exact && applied != "") || (!tc.exact && applied != "count=none") || !strings.Contains(strings.Join(w.Header().Values("Vary"), ","), "Prefer") {
			t.Errorf("incorrect paging headers for %q", tc.pref)
		}
	}
}

func TestCrossOriginContractHeaders(t *testing.T) {
	t.Setenv("CORS_ORIGINS", "https://client.example")
	op := Operation{ID: "edit", Method: "PUT", Path: "/v1/items/{id}", Permission: "item:edit", IfMatch: true, Idempotent: true}
	h := ContractRouter(nil, Auth{}, []Operation{op}, nil, http.NotFoundHandler())
	for _, origin := range []string{"https://client.example", "https://untrusted.example"} {
		r := httptest.NewRequest("OPTIONS", "/v1/items/1", nil)
		r.Header.Set("Origin", origin)
		r.Header.Set("Access-Control-Request-Method", "PUT")
		r.Header.Set("Access-Control-Request-Headers", "if-match,idempotency-key,prefer,authorization,x-kimepop-parent-version")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if origin == "https://untrusted.example" {
			if w.Header().Get("Access-Control-Allow-Origin") != "" {
				t.Fatal("untrusted origin allowed")
			}
			continue
		}
		if w.Code != 204 || w.Header().Get("Access-Control-Allow-Origin") != origin || !strings.Contains(w.Header().Get("Access-Control-Allow-Methods"), "PUT") {
			t.Error("PUT preflight unavailable", w.Code)
		}
		for _, key := range []string{"If-Match", "Idempotency-Key", "Prefer", "Authorization", "X-Kimepop-Parent-Version"} {
			if !strings.Contains(w.Header().Get("Access-Control-Allow-Headers"), key) {
				t.Error("missing", key)
			}
		}
		if !strings.Contains(w.Header().Get("Access-Control-Expose-Headers"), "Preference-Applied") {
			t.Error("preference result hidden")
		}
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("PUT", "/v1/items/1", nil)
	r.Header.Set("Origin", "https://client.example")
	h.ServeHTTP(w, r)
	if w.Code != 401 {
		t.Error("preflight weakened authorization")
	}
}
