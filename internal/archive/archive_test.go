package archive

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestArchiveRetention(t *testing.T) {
	payload := []byte("synthetic-checkpoint")
	digest := sha256.Sum256(payload)
	hash := fmt.Sprintf("%x", digest)
	checksum := base64.StdEncoding.EncodeToString(digest[:])
	file := filepath.Join(t.TempDir(), "snapshot")
	if err := os.WriteFile(file, payload, 0600); err != nil {
		t.Fatal(err)
	}
	date := time.Now().UTC().Add(72 * time.Hour).Truncate(time.Second).Format(time.RFC3339)
	const kms = "test-key"
	var puts atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/snapshot" || r.URL.Query().Get("signature") != "sensitive" {
			t.Error("invalid URL")
		}
		mode := r.URL.Query().Get("test")
		if mode == "redirect" {
			http.Redirect(w, r, "/leak", http.StatusTemporaryRedirect)
			return
		}
		w.Header().Set("x-amz-version-id", "unique")
		if r.Method == "PUT" {
			puts.Add(1)
			body, err := io.ReadAll(r.Body)
			if err != nil || !bytes.Equal(body, payload) || r.Header.Get("x-amz-object-lock-mode") != "COMPLIANCE" || r.Header.Get("x-amz-object-lock-retain-until-date") != date || r.Header.Get("x-amz-checksum-sha256") != checksum || r.Header.Get("If-None-Match") != "*" || r.Header.Get("x-amz-server-side-encryption") != "aws:kms" || r.Header.Get("x-amz-server-side-encryption-aws-kms-key-id") != kms {
				t.Error("missing upload controls")
			}
			return
		}
		if r.Method != "HEAD" || r.Header.Get("x-amz-checksum-mode") != "ENABLED" {
			t.Error("expected HEAD")
		}
		w.Header().Set("Content-Length", fmt.Sprint(len(payload)))
		w.Header().Set("x-amz-checksum-sha256", checksum)
		w.Header().Set("x-amz-object-lock-mode", "COMPLIANCE")
		w.Header().Set("x-amz-object-lock-retain-until-date", date)
		w.Header().Set("x-amz-server-side-encryption", "aws:kms")
		w.Header().Set("x-amz-server-side-encryption-aws-kms-key-id", kms)
		switch mode {
		case "different":
			w.Header().Set("x-amz-version-id", "different")
		case "retention":
			w.Header().Set("x-amz-object-lock-retain-until-date", time.Now().UTC().Format(time.RFC3339))
		case "weak":
			w.Header().Set("x-amz-object-lock-mode", "GOVERNANCE")
		case "checksum":
			w.Header().Set("x-amz-checksum-sha256", "wrong")
		case "kms":
			w.Header().Del("x-amz-server-side-encryption-aws-kms-key-id")
		}
	}))
	defer srv.Close()
	t.Setenv("KIMEPOP_ARCHIVE_ORIGIN", srv.URL)
	t.Setenv("KIMEPOP_ARCHIVE_KMS_KEY", kms)
	t.Setenv("KIMEPOP_ARCHIVE_UNTIL", date)
	endpoint := srv.URL + "/snapshot?signature=sensitive"
	t.Setenv("KIMEPOP_ARCHIVE_PUT", endpoint)
	t.Setenv("KIMEPOP_ARCHIVE_HEAD", endpoint)
	attempt := func(want bool, operation, digest string) {
		t.Helper()
		var out bytes.Buffer
		err := Run(t.Context(), []string{operation, file, digest}, &out, srv.Client().Transport)
		if (err == nil) != want || strings.Contains(out.String()+fmt.Sprint(err), "sensitive") || want && (!strings.Contains(out.String(), hash) || !strings.Contains(out.String(), "unique")) {
			t.Fatal("archive result", operation, want)
		}
	}
	attempt(true, "put", hash)
	attempt(true, "verify", hash)
	attempt(false, "put", strings.Repeat("0", 64))
	for _, bad := range []string{"checksum", "retention", "weak", "kms", "redirect"} {
		t.Setenv("KIMEPOP_ARCHIVE_HEAD", endpoint+"&test="+bad)
		attempt(false, "verify", hash)
	}
	if puts.Load() != 1 {
		t.Fatal("unexpected write")
	}
	t.Setenv("KIMEPOP_ARCHIVE_HEAD", endpoint+"&test=different")
	attempt(false, "put", hash)
	t.Setenv("KIMEPOP_ARCHIVE_HEAD", endpoint)
	t.Setenv("KIMEPOP_ARCHIVE_PUT", strings.Replace(endpoint, "snapshot", "wrong", 1))
	attempt(false, "put", hash)
	t.Setenv("KIMEPOP_ARCHIVE_PUT", endpoint)
	t.Setenv("KIMEPOP_ARCHIVE_UNTIL", "2000-01-01T00:00:00Z")
	attempt(false, "put", hash)
	t.Setenv("KIMEPOP_ARCHIVE_UNTIL", date)
	t.Setenv("KIMEPOP_ARCHIVE_ORIGIN", "http://example.invalid")
	attempt(false, "put", hash)
	if puts.Load() != 2 {
		t.Fatal("invalid destination")
	}
}
