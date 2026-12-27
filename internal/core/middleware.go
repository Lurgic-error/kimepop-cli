package core

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"os"
	"slices"
	"strings"

	swaggerFiles "github.com/swaggo/files/v2"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
)

func middleware(handler http.Handler) http.Handler {
	trust := parseProxy(os.Getenv("TRUST_PROXY"))
	origins := strings.Split(os.Getenv("CORS_ORIGINS"), ",")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get("X-Correlation-ID")
		if id == "" || len(id) > 128 {
			id = rand.Text()
		}
		h := w.Header()
		h.Set("X-Correlation-ID", id)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		if origin := r.Header.Get("Origin"); origin != "" {
			h.Add("Vary", "Origin")
			if slices.Contains(origins, origin) || slices.Contains(origins, "*") {
				h.Set("Access-Control-Allow-Origin", origin)
				h.Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Correlation-ID, If-Match, If-None-Match, Idempotency-Key, Prefer, X-Read-Consistency, X-Export-After, X-Privacy-Request, X-Kimepop-Delegation, X-Kimepop-Attempt, X-Kimepop-Parent-Version")
				h.Set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS")
				h.Set("Access-Control-Expose-Headers", "X-Correlation-ID, Preference-Applied, ETag, Content-Disposition, X-Has-Next, X-Export-Next")
				if r.Method == "OPTIONS" {
					w.WriteHeader(http.StatusNoContent)
					return
				}
			}
		}
		req := r.WithContext(application.WithCorrelationID(r.Context(), id))
		req.RemoteAddr = trust.client(r)
		handler.ServeHTTP(w, req)
	})
}

func mountDocs(mux *http.ServeMux, docs []byte) {
	serve := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write(docs)
	}
	// The upstream index opens a demonstration API on a different server.
	index := http.RedirectHandler("/docs/", http.StatusTemporaryRedirect)
	mux.Handle("GET /docs/dist/{$}", index)
	mux.Handle("GET /docs/dist/index.html", index)
	mux.HandleFunc("GET /docs.json", serve)
	mux.HandleFunc("GET /openapi.json", serve)
	mux.Handle("GET /docs/dist/", http.StripPrefix("/docs/dist/", http.FileServerFS(swaggerFiles.FS)))
	asset := func(path, mime, body string) {
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", mime+"; charset=utf-8")
			w.Write([]byte(body))
		})
	}
	asset("/docs/kimepop-explorer.css", "text/css", explorerStyle)
	asset("/docs/kimepop-interactions.js", "text/javascript", swaggerInteractions)
	asset("/docs/kimepop-explorer.js", "text/javascript", explorerScript)
	// Allow the local bundles and this fixed bootstrap, not arbitrary inline scripts.
	digest := sha256.Sum256([]byte(swaggerInit))
	policy := "default-src 'self'; script-src 'self' 'sha256-" + base64.StdEncoding.EncodeToString(digest[:]) +
		"'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
	ui := func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.Header.Get("Accept"), "application/json") {
			serve(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", policy)
		w.Write([]byte(swaggerPage))
	}
	mux.HandleFunc("GET /docs", ui)
	mux.HandleFunc("GET /docs/{$}", ui)
}

const swaggerInit = `window.ui=SwaggerUIBundle({url:"/docs.json",dom_id:"#swagger-ui",deepLinking:true,filter:false,docExpansion:"list",defaultModelsExpandDepth:1,validatorUrl:null,persistAuthorization:false})`

var swaggerPage = `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>API reference</title><link rel="stylesheet" href="/docs/dist/swagger-ui.css">
<style>` + swaggerStyle + `</style>
<link rel="stylesheet" href="/docs/kimepop-explorer.css">
</head><body><div id="swagger-ui"></div>
<script src="/docs/dist/swagger-ui-bundle.js"></script>
<script>` + swaggerInit + `</script>
<script src="/docs/kimepop-interactions.js"></script>
<script src="/docs/kimepop-explorer.js"></script>
</body></html>`
