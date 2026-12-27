// Package archive stores operator-approved artifacts using S3 Object Lock.
// Presigned capabilities and provider response bodies never enter receipts.
package archive

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"time"
)

var (
	errConfig = errors.New("invalid archive source, checksum, retention or destination")
	errWrite  = errors.New("archive upload failed or uncertain. Verify before retrying")
	errRead   = errors.New("archive retention, encryption or checksum could not be verified")
)

func endpoint(raw, origin string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || "https://"+u.Host != origin || u.User != nil || u.Fragment != "" || u.Path == "" || u.Path == "/" || u.RawQuery == "" {
		return nil, errConfig
	}
	return u, nil
}

func Run(ctx context.Context, args []string, out io.Writer, transport http.RoundTripper) error {
	if len(args) != 3 || args[0] != "put" && args[0] != "verify" {
		return errConfig
	}
	upload := args[0] == "put"
	origin := os.Getenv("KIMEPOP_ARCHIVE_ORIGIN")
	kms := os.Getenv("KIMEPOP_ARCHIVE_KMS_KEY")
	until, err := time.Parse(time.RFC3339, os.Getenv("KIMEPOP_ARCHIVE_UNTIL"))
	if err != nil || kms == "" || until.Nanosecond() != 0 || !until.After(time.Now()) {
		return errConfig
	}
	head, err := endpoint(os.Getenv("KIMEPOP_ARCHIVE_HEAD"), origin)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, "HEAD", head.String(), nil)
	if err != nil {
		return errConfig
	}
	req.Header.Set("x-amz-checksum-mode", "ENABLED")
	info, err := os.Lstat(args[1])
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() < 1 || info.Size() > 5<<30 {
		return errConfig
	}
	f, err := os.Open(args[1])
	if err != nil {
		return errConfig
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(opened, info) {
		return errConfig
	}
	h := sha256.New()
	if n, err := io.Copy(h, f); err != nil || n != info.Size() || hex.EncodeToString(h.Sum(nil)) != args[2] {
		return errConfig
	}
	checksum := base64.StdEncoding.EncodeToString(h.Sum(nil))
	client := http.Client{Transport: transport, Timeout: 10 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	var version string
	if upload {
		put, err := endpoint(os.Getenv("KIMEPOP_ARCHIVE_PUT"), origin)
		if err != nil || put.EscapedPath() != head.EscapedPath() {
			return errConfig
		}
		if _, err = f.Seek(0, io.SeekStart); err != nil {
			return errConfig
		}
		write, err := http.NewRequestWithContext(ctx, "PUT", put.String(), io.LimitReader(f, info.Size()))
		if err != nil {
			return errConfig
		}
		write.ContentLength = info.Size()
		write.Header.Set("If-None-Match", "*")
		write.Header.Set("x-amz-sdk-checksum-algorithm", "SHA256")
		write.Header.Set("x-amz-checksum-sha256", checksum)
		write.Header.Set("x-amz-server-side-encryption", "aws:kms")
		write.Header.Set("x-amz-server-side-encryption-aws-kms-key-id", kms)
		write.Header.Set("x-amz-object-lock-mode", "COMPLIANCE")
		write.Header.Set("x-amz-object-lock-retain-until-date", until.UTC().Format(time.RFC3339))
		result, err := client.Do(write)
		if err != nil {
			return errWrite
		}
		result.Body.Close()
		version = result.Header.Get("x-amz-version-id")
		if result.StatusCode != 200 || version == "" || version == "null" {
			return errWrite
		}
	}
	res, err := client.Do(req)
	if err != nil {
		return errRead
	}
	defer res.Body.Close()
	get := res.Header.Get
	actual := get("x-amz-version-id")
	locked, err := time.Parse(time.RFC3339, get("x-amz-object-lock-retain-until-date"))
	if err != nil || res.StatusCode != 200 || res.ContentLength != info.Size() || actual == "" || actual == "null" || upload && actual != version ||
		get("x-amz-object-lock-mode") != "COMPLIANCE" || locked.Before(until) || get("x-amz-checksum-sha256") != checksum ||
		get("x-amz-server-side-encryption") != "aws:kms" || get("x-amz-server-side-encryption-aws-kms-key-id") != kms {
		return errRead
	}
	return json.NewEncoder(out).Encode(map[string]any{"version": actual, "sha256": args[2], "bytes": info.Size(), "retainUntil": locked.UTC(), "mode": "COMPLIANCE"})
}
