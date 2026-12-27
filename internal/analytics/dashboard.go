package analytics

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

type Widget struct {
	Report       Report
	Name, Target string
	TTL          time.Duration
}
type Indicator struct {
	Value, Previous, Change, Explanation string
	Met, Alert                           bool
	AsOf                                 time.Time
	Points                               []Point
}
type Cache struct {
	mu      sync.Mutex
	entries map[[32]byte]Indicator
}

// Load must enforce current row-level grants including tenant and assignment.
type Load func(context.Context, Access) ([]Row, error)

func (c *Cache) Snapshot(ctx context.Context, p Access, w Widget, q Parameters, at time.Time, load Load) (Indicator, error) {
	if _, err := w.Report.project(p, q, false); err != nil {
		return Indicator{}, err
	}
	target, err := exact(w.Target)
	if err != nil || !ident.MatchString(w.Name) || w.TTL < 0 || w.TTL > time.Hour || at.IsZero() || load == nil {
		return Indicator{}, errInput
	}
	if err := ctx.Err(); err != nil {
		return Indicator{}, err
	}
	data, err := json.Marshal([]any{p, w, q})
	if err != nil {
		return Indicator{}, err
	}
	key := sha256.Sum256(data)
	c.mu.Lock()
	hit, ok := c.entries[key]
	c.mu.Unlock()
	if ok && !at.Before(hit.AsOf) && at.Before(hit.AsOf.Add(w.TTL)) {
		hit.Points = slices.Clone(hit.Points)
		return hit, nil
	}
	rows, err := load(ctx, p)
	if err != nil {
		return Indicator{}, err
	}
	result, err := w.Report.Analyze(p, rows, q)
	if err != nil {
		return Indicator{}, err
	}
	n := len(result.Series)
	if n == 0 {
		return Indicator{}, errInput
	}
	last := result.Series[n-1]
	amount, ok := new(big.Rat).SetString(last.Value)
	if !ok {
		return Indicator{}, errInput
	}
	met := amount.Cmp(target) >= 0
	out := Indicator{Points: result.Series, Value: last.Value, Change: last.Change, Met: met, Alert: !met, AsOf: at,
		Explanation: fmt.Sprintf("%s v%d sums %s for period %s. Target is at least %s.", w.Report.Name, w.Report.Version, w.Report.Measure, last.Period, w.Target)}
	if n > 1 {
		out.Previous = result.Series[n-2].Value
	}
	if w.TTL > 0 && p.ScopeRevision != "" {
		c.mu.Lock()
		if c.entries == nil || len(c.entries) >= 256 {
			c.entries = make(map[[32]byte]Indicator)
		}
		c.entries[key] = out
		c.mu.Unlock()
		out.Points = slices.Clone(out.Points)
	}
	return out, nil
}

func (c *Cache) Handler(w Widget, auth func(*http.Request) (Access, error), load Load) http.Handler {
	return http.HandlerFunc(func(dst http.ResponseWriter, r *http.Request) {
		dst.Header().Set("Cache-Control", "private, no-store")
		dst.Header().Set("X-Content-Type-Options", "nosniff")
		path := "/api/v1/dashboard/" + w.Name
		if r.Method != http.MethodGet {
			dst.Header().Set("Allow", "GET")
			dst.WriteHeader(405)
			return
		}
		period, detail := strings.CutPrefix(r.URL.Path, path+"/")
		if r.URL.Path != path && (!detail || period == "" || strings.Contains(period, "/") || w.Report.Period == "") {
			http.NotFound(dst, r)
			return
		}
		p, err := auth(r)
		if err != nil {
			dst.WriteHeader(401)
			return
		}
		if len(r.URL.RawQuery) > 4096 {
			dst.WriteHeader(400)
			return
		}
		values, err := url.ParseQuery(r.URL.RawQuery)
		if err != nil {
			dst.WriteHeader(400)
			return
		}
		q := Parameters{Filter: map[string]string{}}
		for k, v := range values {
			if len(v) != 1 || detail && k == w.Report.Period {
				dst.WriteHeader(400)
				return
			}
			q.Filter[k] = v[0]
		}
		var body any
		if detail {
			q.Filter[w.Report.Period] = period
			if _, err = w.Report.project(p, q, false); err == nil {
				var rows []Row
				if rows, err = load(r.Context(), p); err == nil {
					body, err = w.Report.Preview(p, rows, q, 100)
				}
			}
		} else {
			body, err = c.Snapshot(r.Context(), p, w, q, time.Now().UTC(), load)
		}
		if err != nil {
			dst.WriteHeader(403)
			return
		}
		dst.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(dst).Encode(body)
	})
}
