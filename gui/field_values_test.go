package gui

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestFieldValuesEmbeddedValidator(t *testing.T) {
	const host = "127.0.0.1:4317"
	const path = "/templates/core/utils/fieldValues.js"
	editor := handler(host)
	for _, tc := range []struct {
		host, path string
		want       int
	}{
		{host, path, http.StatusOK},
		{host, "/templates/core/utils/inflection.js", http.StatusOK},
		{"other.example", "/templates/core/utils/inflection.js", http.StatusForbidden},
		{host, "/templates/core/utils/formulas.js", http.StatusNotFound},
		{"other.example", path, http.StatusForbidden},
	} {
		recorder := httptest.NewRecorder()
		editor.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "http://"+tc.host+tc.path, nil))
		if recorder.Code != tc.want {
			t.Fatalf("%s %s got %d", tc.host, tc.path, recorder.Code)
		}
		if tc.want == http.StatusOK && (recorder.Header().Get("Content-Type") != "text/javascript" || !strings.Contains(recorder.Body.String(), "export default module.exports;")) {
			t.Fatal("missing JavaScript validator export")
		}
		if tc.want == http.StatusOK && tc.path != path && !strings.Contains(recorder.Body.String(), "function normalizeEntityName(") {
			t.Fatal("missing embedded naming contract")
		}
	}
}
