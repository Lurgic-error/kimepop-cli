package blob

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"time"
)

// Links authorizes one exact chunk or download. The handler must provide
// the authenticated scope independently of the opaque URL.
type Links struct {
	Vault      *Vault
	SigningKey []byte
	Origin     string
}

func origin(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && raw == "https://"+u.Host
}
func (l Links) url(s Scope, id, method string, offset, n, expires int64) string {
	payload, _ := json.Marshal([]any{"kimepop-transfer-v1", l.Origin, s, id, method, offset, n, expires})
	mac := hmac.New(sha256.New, l.SigningKey)
	mac.Write(payload)
	query := url.Values{"offset": {strconv.FormatInt(offset, 10)}, "bytes": {strconv.FormatInt(n, 10)}, "expires": {strconv.FormatInt(expires, 10)}, "sig": {base64.RawURLEncoding.EncodeToString(mac.Sum(nil))}}
	return l.Origin + "/transfers/" + id + "?" + query.Encode()
}
func (l Links) Sign(ctx context.Context, s Scope, id, method string, offset, n int64, ttl time.Duration) (string, error) {
	v := l.Vault
	if v == nil || !origin(l.Origin) || len(l.SigningKey) < 32 || ttl < time.Second || ttl > 15*time.Minute {
		return "", errBlob
	}
	v.mu.Lock()
	m, err := v.load(s, id)
	v.mu.Unlock()
	if err != nil {
		return "", errBlob
	}
	switch method {
	case "GET":
		if !v.allow(ctx, s, "download") || m.State != "published" || offset != 0 || n != 0 || !v.cfg.Finalize(ctx, s, m.Upload, "download") {
			return "", errBlob
		}
	case "PUT":
		if !v.allow(ctx, s, "append") || s.Actor != m.Scope.Actor || m.State != "uploading" || offset != m.Offset || n <= 0 || n > m.Size-offset {
			return "", errBlob
		}
	default:
		return "", errBlob
	}
	return l.url(s, id, method, offset, n, v.cfg.Clock().Add(ttl).Unix()), nil
}
func (l Links) Transfer(r *http.Request, s Scope, out io.Writer) error {
	if l.Vault == nil || !origin(l.Origin) || len(l.SigningKey) < 32 || len(r.RequestURI) > 2048 || "https://"+r.Host != l.Origin {
		return errBlob
	}
	q := r.URL.Query()
	number := func(k string) int64 {
		v, err := strconv.ParseInt(q.Get(k), 10, 64)
		if err != nil {
			return -1
		}
		return v
	}
	offset, n, exp := number("offset"), number("bytes"), number("expires")
	path := r.URL.Path
	if len(path) != len("/transfers/")+32 || l.Vault.cfg.Clock().Unix() >= exp {
		return errBlob
	}
	id := path[len("/transfers/"):]
	expected := l.url(s, id, r.Method, offset, n, exp)
	if !hmac.Equal([]byte(expected), []byte(l.Origin+r.URL.RequestURI())) {
		return errBlob
	}
	if r.Method == "GET" {
		return l.Vault.Download(r.Context(), s, id, out)
	}
	if r.Method != "PUT" || r.ContentLength != n {
		return errBlob
	}
	_, err := l.Vault.Append(r.Context(), s, id, offset, r.Body, n)
	return err
}

// Remote streams opaque objects using per-operation signed URLs supplied
// by a trusted service credential adapter. Redirects are never followed.
type Remote struct {
	Provider, Origin string
	Transport        http.RoundTripper
	Authorize        func(context.Context, string, string) (string, error)
}

var objectKey = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$`)
var errStorage = errors.New("object storage operation failed")

func (r Remote) request(ctx context.Context, method, key string, body io.Reader, size int64, dest io.Writer) error {
	switch r.Provider {
	case "s3", "minio", "azure", "gcs":
	default:
		return errStorage
	}
	if !origin(r.Origin) || !objectKey.MatchString(key) || r.Authorize == nil || size < 0 || size > 1<<40 {
		return errStorage
	}
	raw, err := r.Authorize(ctx, key, method)
	if err != nil {
		return errStorage
	}
	req, err := http.NewRequestWithContext(ctx, method, raw, body)
	if err != nil || req.URL.User != nil || req.URL.Fragment != "" || req.URL.Path == "" || req.URL.RawQuery == "" || req.URL.Scheme+"://"+req.URL.Host != r.Origin {
		return errStorage
	}
	if method == "PUT" {
		req.ContentLength = size
		if r.Provider == "azure" {
			req.Header.Set("x-ms-blob-type", "BlockBlob")
		}
	}
	req.Header.Set("Accept-Encoding", "identity")
	client := http.Client{Transport: r.Transport, Timeout: 30 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return errStorage
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return errStorage
	}
	if method == "GET" {
		if res.StatusCode != 200 || res.ContentLength > size || dest == nil {
			return errStorage
		}
		n, err := io.Copy(dest, io.LimitReader(res.Body, size))
		var check [1]byte
		if err != nil || n != size {
			return errStorage
		}
		if _, err := io.ReadFull(res.Body, check[:]); err != io.EOF {
			return errStorage
		}
	}
	return nil
}
func (r Remote) Put(ctx context.Context, key string, in io.Reader, size int64) error {
	if in == nil || size <= 0 {
		return errStorage
	}
	return r.request(ctx, "PUT", key, io.LimitReader(in, size), size, nil)
}
func (r Remote) Get(ctx context.Context, key string, out io.Writer, size int64) error {
	return r.request(ctx, "GET", key, nil, size, out)
}
func (r Remote) Delete(ctx context.Context, key string) error {
	return r.request(ctx, "DELETE", key, nil, 0, nil)
}
