package core

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

func TestSwaggerLocalBrowser(t *testing.T) {
	mux := http.NewServeMux()
	mountDocs(mux, []byte(`{"paths":{}}`))
	for _, path := range []string{"/docs", "/docs/"} {
		response := httptest.NewRecorder()
		mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		page := response.Body.String()
		if response.Code != 200 || !strings.HasPrefix(response.Header().Get("Content-Type"), "text/html") {
			t.Fatalf("%s did not serve the API explorer", path)
		}
		for _, local := range []string{`href="/docs/dist/swagger-ui.css"`, `src="/docs/dist/swagger-ui-bundle.js"`, `url:"/docs.json"`, "validatorUrl:null"} {
			if !strings.Contains(page, local) {
				t.Errorf("%s missing local Swagger setting %s", path, local)
			}
		}
		if !strings.Contains(page, "@media") || !strings.Contains(page, ".parameters-col_description") {
			t.Errorf("%s needs reflow for the field controls on narrow screens", path)
		}
		if regexp.MustCompile(`border-(left|right|top|bottom)\s*:`).MatchString(page) {
			t.Errorf("%s applies a one-sided border", path)
		}
	}
}
