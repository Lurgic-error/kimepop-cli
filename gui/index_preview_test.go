package gui

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDesignerOfflineIndexPreview(t *testing.T) {
	const host = "127.0.0.1:4689"
	const local = "http://" + host
	const draft = "{\"runtime\":\"go\",\"database\":\"postgres\",\"name\":\"inventory\",\"module\":\"crmSurvey\",\"columns\":[{\"field\":\"rating\",\"direction\":-1},{\"field\":\"code\",\"direction\":1}],\"unique\":true}"
	h := handler(host)
	post := func(body, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", local+"/index-preview", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	for _, driver := range []string{"postgres", "sqlite"} {
		w := post(strings.Replace(draft, "postgres", driver, 1), local)
		var result struct {
			SQL        string
			SourceOnly bool
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || !result.SourceOnly ||
			!strings.HasPrefix(result.SQL, "CREATE UNIQUE INDEX IF NOT EXISTS kp_") ||
			!strings.Contains(result.SQL, "ON kp_records ((data ->> 'rating') DESC,(data ->> 'code') ASC) WHERE module = 'crmSurvey'") {
			t.Fatalf("%s offline index preview failed (%d)", driver, w.Code)
		}
	}
	if post(draft, "https://example.invalid").Code != 403 || post(strings.Repeat("x", 8193), local).Code != 413 {
		t.Fatal("only small same-origin declarations may be previewed")
	}
	for _, bad := range []string{
		"{}", draft + "{}", strings.Replace(draft, "crmSurvey", "crmSurvey' OR TRUE", 1),
		strings.Replace(draft, "\"code\"", "\"rating\"", 1), strings.Replace(draft, "\"code\"", "\"a/b\"", 1),
		strings.Replace(draft, "\"direction\":-1", "\"direction\":0", 1), strings.Replace(draft, "true", "null", 1),
		strings.Replace(draft, "\"columns\":", "\"sql\":\"SELECT 1\",\"columns\":", 1),
	} {
		if w := post(bad, local); w.Code != 400 {
			t.Fatalf("invalid shape status %d", w.Code)
		}
	}
}
