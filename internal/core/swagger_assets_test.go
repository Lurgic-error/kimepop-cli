package core

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSwaggerDistributionIndex(t *testing.T) {
	mux := http.NewServeMux()
	mountDocs(mux, nil)
	for _, path := range []string{"/docs/dist/", "/docs/dist/index.html"} {
		got := httptest.NewRecorder()
		mux.ServeHTTP(got, httptest.NewRequest(http.MethodGet, path, nil))
		if got.Code != http.StatusTemporaryRedirect || got.Header().Get("Location") != "/docs/" {
			t.Errorf("%s should open this service's API reference, not the upstream demo (%d)", path, got.Code)
		}
	}
}

func TestSwaggerExplorerAssets(t *testing.T) {
	mux := http.NewServeMux()
	const spec = `{"openapi":"3.0.3","paths":{}}`
	mountDocs(mux, []byte(spec))
	get := func(path, accept string) *httptest.ResponseRecorder {
		t.Helper()
		request := httptest.NewRequest(http.MethodGet, path, nil)
		request.Header.Set("Accept", accept)
		result := httptest.NewRecorder()
		mux.ServeHTTP(result, request)
		return result
	}
	for _, path := range []string{"/docs.json", "/openapi.json", "/docs", "/docs/"} {
		got := get(path, "application/json")
		if got.Code != 200 || got.Body.String() != spec {
			t.Errorf("%s changed the OpenAPI response", path)
		}
	}
	for _, path := range []string{"/docs", "/docs/"} {
		doc := get(path, "text/html")
		content := doc.Body.String()
		if !strings.Contains(content, "<style>"+swaggerStyle+"</style>") {
			t.Errorf("%s is missing the shared Swagger style", path)
		}
		if policy := doc.Header().Get("Content-Security-Policy"); !strings.Contains(policy, "script-src 'self' 'sha256-") ||
			strings.Contains(policy, "script-src 'self' 'unsafe-inline'") {
			t.Errorf("%s must restrict scripts to local assets and the fixed initializer", path)
		}
		for _, setting := range []string{
			`name="viewport"`, "window.ui", "deepLinking:true", "filter:false",
			`docExpansion:"list"`, "defaultModelsExpandDepth:1", "persistAuthorization:false", "validatorUrl:null",
		} {
			if !strings.Contains(content, setting) {
				t.Errorf("%s is missing %s", path, setting)
			}
		}
		for _, asset := range []string{
			"<style>", "</style>", `href="/docs/kimepop-explorer.css"`,
			`src="/docs/dist/swagger-ui-bundle.js"`, `src="/docs/kimepop-interactions.js"`, `src="/docs/kimepop-explorer.js"`,
		} {
			var present bool
			_, content, present = strings.Cut(content, asset)
			if !present {
				t.Errorf("%s has missing or unordered local asset %s", path, asset)
				break
			}
		}
	}
	for _, tc := range []struct{ path, mime, body string }{
		{"/docs/kimepop-explorer.css", "text/css", explorerStyle},
		{"/docs/kimepop-interactions.js", "text/javascript", swaggerInteractions},
		{"/docs/kimepop-explorer.js", "text/javascript", explorerScript},
	} {
		got := get(tc.path, "*/*")
		if got.Code != 200 || !strings.HasPrefix(got.Header().Get("Content-Type"), tc.mime) || tc.body == "" || got.Body.String() != tc.body {
			t.Errorf("missing local explorer asset %s (%d)", tc.path, got.Code)
		}
	}
	for _, path := range []string{"/docs/kimepop-explorer.js.map", "/docs/swagger.config.js", "/docs/kimepop-explorer.js/extra"} {
		if get(path, "*/*").Code != 404 {
			t.Errorf("served unexpected asset %s", path)
		}
	}
}
