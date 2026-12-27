package core

import (
	"encoding/json"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type versionNotice struct{ Deprecated, Sunset string }
type restResponse struct {
	http.ResponseWriter
	head, problem, router, replaced bool
}

func (w *restResponse) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *restResponse) Write(b []byte) (int, error) {
	if w.head || w.replaced {
		return len(b), nil
	}
	return w.ResponseWriter.Write(b)
}

func (w *restResponse) WriteHeader(status int) {
	// ServeMux emits plain text for missing routes and disallowed methods.
	// Keep its status and Allow header. Never copy the URL or error text.
	if w.problem && w.router && (status == 404 || status == 405) && strings.HasPrefix(w.Header().Get("Content-Type"), "text/plain") {
		code := "NOT_FOUND"
		if status == 405 {
			code = "METHOD_NOT_ALLOWED"
		}
		w.replaced = true
		w.Header().Del("Content-Length")
		writeProblem(w.ResponseWriter, problem{status, code, http.StatusText(status)}, nil, w.head)
		return
	}
	w.ResponseWriter.WriteHeader(status)
}

// Explicit JSON types only. A wildcard or a quoted parameter cannot opt a
// legacy client into a different error representation. Keep the same
// negotiation in the generated Express middleware.
var jsonRange = regexp.MustCompile(`(?i)^application/(problem\+)?json(?:[ \t]*;[ \t]*q[ \t]*=[ \t]*(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?))?$`)

func requestsProblem(values []string) bool {
	var plain, issue float64
	for _, line := range values {
		if strings.Contains(line, "\"") {
			continue
		}
		for part := range strings.SplitSeq(line, ",") {
			m := jsonRange.FindStringSubmatch(strings.TrimSpace(part))
			if m == nil {
				continue
			}
			q := 1.0
			if m[2] != "" {
				q, _ = strconv.ParseFloat(m[2], 64)
			}
			if m[1] == "" {
				plain = max(plain, q)
			} else {
				issue = max(issue, q)
			}
		}
	}
	return issue > 0 && issue >= plain
}

func restVersions(prefix string, next http.Handler) http.Handler {
	aliases := map[string]versionNotice{}
	if raw := os.Getenv("API_ALIASES"); raw != "" && json.Unmarshal([]byte(raw), &aliases) != nil {
		panic("invalid API_ALIASES")
	}
	for path, n := range aliases {
		if !validPrefix.MatchString(path) || !strings.HasPrefix(path, "/api/") || strings.Count(path, "/") != 2 || strings.HasPrefix(prefix+"/", path+"/") {
			panic("invalid API alias")
		}
		for _, d := range []string{n.Deprecated, n.Sunset} {
			if d != "" {
				if _, err := time.Parse(time.DateOnly, d); err != nil {
					panic("invalid API alias date")
				}
			}
		}
		if n.Sunset != "" && n.Sunset <= n.Deprecated {
			panic("invalid API sunset")
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for path, n := range aliases {
			if !strings.HasPrefix(r.URL.Path, path+"/") {
				continue
			}
			if n.Deprecated != "" {
				d, _ := time.Parse(time.DateOnly, n.Deprecated)
				w.Header().Set("Deprecation", "@"+strconv.FormatInt(d.Unix(), 10))
			}
			if n.Sunset != "" {
				d, _ := time.Parse(time.DateOnly, n.Sunset)
				w.Header().Set("Sunset", d.UTC().Format(http.TimeFormat))
			}
			r = r.Clone(r.Context())
			r.URL.Path = prefix + strings.TrimPrefix(r.URL.Path, path)
			if r.URL.RawPath != "" {
				r.URL.RawPath = prefix + strings.TrimPrefix(r.URL.RawPath, path)
			}
			break
		}
		problem := requestsProblem(r.Header.Values("Accept"))
		if r.Method == "HEAD" || problem {
			w = &restResponse{ResponseWriter: w, head: r.Method == "HEAD", problem: problem,
				router: r.URL.Path == prefix || strings.HasPrefix(r.URL.Path, prefix+"/")}
		}
		next.ServeHTTP(w, r)
	})
}

func options(routes *http.ServeMux) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "OPTIONS" {
			var methods []string
			for _, method := range []string{"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"} {
				test := r.Clone(r.Context())
				test.Method = method
				if _, pattern := routes.Handler(test); pattern != "" {
					methods = append(methods, method)
				}
			}
			if len(methods) > 0 {
				w.Header().Set("Allow", strings.Join(append(methods, "OPTIONS"), ", "))
				w.WriteHeader(204)
				return
			}
		}
		routes.ServeHTTP(w, r)
	})
}

func problemDetails(w http.ResponseWriter, p problem, fields []string) bool {
	// Inspect the negotiated response through the denial audit wrapper,
	// but still write through that wrapper so it records the actual status.
	for current := w; ; {
		switch res := current.(type) {
		case *responseStatus:
			current = res.Unwrap()
		case *restResponse:
			if res.problem {
				writeProblem(w, p, fields, res.head)
			}
			return res.problem
		default:
			return false
		}
	}
}

func writeProblem(w http.ResponseWriter, p problem, fields []string, head bool) {
	paths := make([]string, len(fields))
	for i, name := range fields {
		paths[i] = "/" + strings.NewReplacer("~", "~0", "/", "~1").Replace(name)
	}
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Add("Vary", "Accept")
	w.WriteHeader(p.Status)
	if !head {
		_ = json.NewEncoder(w).Encode(Record{"type": "about:blank", "title": http.StatusText(p.Status), "detail": p.Message, "status": p.Status, "code": p.Code, "fields": paths})
	}
}
