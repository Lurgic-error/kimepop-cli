package dispatch

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/jobs"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type ExpiryClient struct {
	client        *http.Client
	target, token string
	until         time.Time
}

var expiryPath = regexp.MustCompile(`^(/[A-Za-z0-9_-]+)+$`)
var expiryKey = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// No redirects, proxy inheritance or trust fallback. The operator supplies
// the exact collection URL, a private CA bundle and a short-lived service
// credential. Activation validates the profile without sending any request.
func ExpiryGateway(m schema.Module, endpoint, caPath, token string) (ExpiryClient, error) {
	var empty ExpiryClient
	id, _ := m.ExpiryJob()
	until, fits := identity.ExpiryProfile(token, id, m.Key)
	u, err := url.Parse(endpoint)
	if err != nil || len(endpoint) > 2048 || !fits || u.Scheme != "https" || u.Hostname() == "" ||
		u.User != nil || u.RawPath != "" || endpoint != "https://"+u.Host+u.Path ||
		!expiryPath.MatchString(u.Path) || !strings.HasSuffix(u.Path, "/"+m.BasePath) {
		return empty, errDelivery
	}
	info, err := os.Lstat(caPath)
	if err != nil || !info.Mode().IsRegular() || info.Size() < 1 || info.Size() > 1<<20 {
		return empty, errDelivery
	}
	raw, err := os.ReadFile(caPath)
	if err != nil || len(raw) > 1<<20 {
		return empty, errDelivery
	}
	pool := x509.NewCertPool()
	added := false
	for data := bytes.TrimSpace(raw); len(data) > 0; {
		if !bytes.HasPrefix(data, []byte("-----BEGIN CERTIFICATE-----")) {
			return empty, errDelivery
		}
		block, rest := pem.Decode(data)
		if block == nil || block.Type != "CERTIFICATE" || len(block.Headers) != 0 {
			return empty, errDelivery
		}
		cert, err := x509.ParseCertificate(block.Bytes)
		if err != nil || !cert.IsCA {
			return empty, errDelivery
		}
		pool.AddCert(cert)
		added = true
		data = bytes.TrimSpace(rest)
	}
	if !added {
		return empty, errDelivery
	}
	return ExpiryClient{
		client: &http.Client{
			Timeout: 5 * time.Second,
			Transport: &http.Transport{DisableKeepAlives: true, MaxResponseHeaderBytes: 16 << 10,
				TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS13, RootCAs: pool}},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		target: endpoint, token: token, until: until,
	}, nil
}

func (c ExpiryClient) send(ctx context.Context, lease jobs.Lease, record string, revision int) error {
	if c.client == nil || !expiryKey.MatchString(record) || revision < 1 || !c.until.After(time.Now()) {
		return errDelivery
	}
	body := fmt.Sprintf(`{"status":"expired","reason":"Scheduled expiry","version":%d}`, revision)
	r, err := http.NewRequestWithContext(ctx, http.MethodPatch, c.target+"/"+record+"/status", strings.NewReader(body))
	if err != nil {
		return errDelivery
	}
	r.Header.Set("Authorization", "Bearer "+c.token)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Kimepop-Expiry", lease.ExpiryStamp(record, revision))
	response, err := c.client.Do(r)
	if err != nil {
		return errDelivery
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return errDelivery
	}
	return nil
}

type expiryItem struct {
	id      string
	version int
}

// Page through the public identity and state clock. Do not read user fields,
// call the service under a database lock or infer success from transport alone.
func (c ExpiryClient) RunExpiry(ctx context.Context, db *sql.DB, q jobs.Service, l jobs.Lease, m schema.Module) (map[string]any, error) {
	id, scope := m.ExpiryJob()
	if id == "" || id != l.ID || !l.Until.After(time.Now()) {
		return nil, errDelivery
	}
	encoded, err := json.Marshal(m.WorkflowPolicy)
	if err != nil {
		return nil, errDelivery
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(encoded))
	const query = `SELECT id,data->>'version',data->>'isArchived',
	data->'metadata'->'workflow'->>'fingerprint',data->'metadata'->'workflow'->>'enteredAt'
	FROM kp_records WHERE module=$1 AND id>$2 AND data->>'status'=$3 ORDER BY id LIMIT 128`
	var cursor string
	var overdue, stale, expired int
	now := time.Now().UTC()
	g := m.WorkflowPolicy.Guards[0]
	cal := m.WorkflowPolicy.Calendar
	for {
		rows, err := db.QueryContext(ctx, query, m.Key, cursor, g.From)
		if err != nil {
			return nil, errDelivery
		}
		var pending []expiryItem
		count := 0
		for rows.Next() {
			var revision int
			var archived, fingerprint, instant sql.NullString
			if err := rows.Scan(&cursor, &revision, &archived, &fingerprint, &instant); err != nil {
				rows.Close()
				return nil, errDelivery
			}
			count++
			if archived.String == "1" || strings.EqualFold(archived.String, "true") {
				continue
			}
			entered, err := time.Parse(time.RFC3339Nano, instant.String)
			switch {
			case err != nil || entered.IsZero() || fingerprint.String != digest || entered.After(now):
				stale++
			case now.After(cal.Deadline(entered, g.WithinMinutes)):
				overdue++
			case !now.Before(cal.Deadline(entered, g.AfterMinutes)):
				pending = append(pending, expiryItem{cursor, revision})
			}
		}
		if rows.Close() != nil || rows.Err() != nil {
			return nil, errDelivery
		}
		for _, item := range pending {
			state, err := q.Get(ctx, id)
			if err != nil || state.Status != "running" || state.Token != l.Token || !state.Until.After(time.Now()) || state.Expiry != scope {
				return nil, errDelivery
			}
			if err := c.send(ctx, l, item.id, item.version); err != nil {
				return nil, errDelivery
			}
			var version int
			var status string
			err = db.QueryRowContext(ctx, "SELECT data->>'version',data->>'status' FROM kp_records WHERE module=$1 AND id=$2",
				m.Key, item.id).Scan(&version, &status)
			if err != nil || status != "expired" || version != item.version+1 {
				return nil, errDelivery
			}
			expired++
		}
		if count < 128 {
			break
		}
	}
	return map[string]any{"module": m.Key, "overdue": overdue, "needsReview": stale, "expired": expired, "checkedAt": now}, nil
}
