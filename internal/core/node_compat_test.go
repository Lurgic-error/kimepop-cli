package core

import (
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestNodeCompatibilityBoundary(t *testing.T) {
	var m Module
	m.Key, m.ID, m.Path = "item", "itemId", "/api/v1/items"
	m.Authorize = func(_ Record, _ string, r Record) bool { return r["visible"] == true }
	m.Routes = []schema.Route{{Action: "list", Method: "GET", Path: m.Path, Permission: "item:read"}}
	for _, tc := range []struct {
		modules string
		iam     bool
		status  int
	}{
		{"", false, 400}, {"other,itemized", false, 400}, {"*", false, 400}, {"item", true, 400}, {"other,item", false, 200},
	} {
		t.Setenv("KIMEPOP_NODE_COMPAT_MODULES", tc.modules)
		m.IAM = tc.iam
		h := Handler(new(pagingRows), []Module{m}, Auth{Dev: true}, nil)
		r := httptest.NewRequest("GET", m.Path+"?page=1.5&limit=2.5", nil)
		r.Header.Set("Prefer", "count=none")
		r.Header.Set("X-Node-Compatibility", "true")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Errorf("%+v HTTP %d", tc, w.Code)
			continue
		}
		if w.Code == 200 {
			var got struct {
				Data []Record
				Meta Record
			}
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if len(got.Data) != 2 || got.Data[0]["itemId"] != "4" || got.Data[1]["itemId"] != "6" || got.Meta["page"] != 1.5 || got.Meta["pages"] != float64(2) || got.Meta["total"] != float64(4) || w.Header().Get("Preference-Applied") != "" {
				t.Errorf("scope, offset or totals changed: %+v", got)
			}
		}
	}
}
