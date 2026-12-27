package blob

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"image"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func settings(t *testing.T) (Config, Scope) {
	t.Helper()
	key := make([]byte, 32)
	rand.Read(key)
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	s := Scope{"east", "report", "r1", "alice", "review"}
	config := Config{Finalize: func(context.Context, Scope, Upload, string) bool { return true }, Directory: dir, EncryptionKey: key, MaxBytes: 32 << 20, Allow: func(_ context.Context, scope Scope, op string) bool { return scope.Actor == "alice" }, Scan: func(_ context.Context, in io.Reader) error { _, err := io.Copy(io.Discard, in); return err }}
	return config, s
}
func TestResumableStorage(t *testing.T) {
	ctx := t.Context()
	cfg, scope := settings(t)
	v, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	data := bytes.Repeat([]byte("private synthetic content\n"), 450000)
	n := int64(len(data))
	u, err := v.Begin(ctx, scope, n, "text/plain")
	if err != nil {
		t.Fatal(err)
	}
	const split = 1250001
	if _, err = v.Append(ctx, scope, u.ID, 0, bytes.NewReader(data[:split]), split); err != nil {
		t.Fatal(err)
	}
	if err = v.Close(); err != nil {
		t.Fatal(err)
	}
	v, err = Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()
	status, err := v.Progress(ctx, scope, u.ID)
	if err != nil || status.Offset != split || status.Size != n || status.State != "uploading" {
		t.Fatal(status, err)
	}
	if _, err = v.Append(ctx, scope, u.ID, split, strings.NewReader("partial"), 64); err == nil {
		t.Fatal("short chunk committed")
	}
	if _, err = v.Append(ctx, scope, u.ID, 0, strings.NewReader("replay"), 6); err == nil {
		t.Fatal("stale offset accepted")
	}
	if _, err = v.Append(ctx, scope, u.ID, split, bytes.NewReader(data[split:]), n-split); err != nil {
		t.Fatal(err)
	}
	if v.Download(ctx, scope, u.ID, io.Discard) == nil {
		t.Fatal("pre-scan read")
	}
	result, err := v.Finish(ctx, scope, u.ID)
	if err != nil || result.Digest != fmt.Sprintf("%x", sha256.Sum256(data)) || result.State != "staged" {
		t.Fatal(result, err)
	}
	if v.Download(ctx, scope, u.ID, io.Discard) == nil {
		t.Fatal("uncommitted attachment read")
	}
	if err = v.Publish(ctx, scope, u.ID); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*Scope){func(s *Scope) { s.Tenant = "other" }, func(s *Scope) { s.Record = "other" }, func(s *Scope) { s.Actor = "other" }, func(s *Scope) { s.Purpose = "other" }} {
		other := scope
		change(&other)
		if v.Download(ctx, other, u.ID, io.Discard) == nil {
			t.Fatal("cross-scope read")
		}
	}
	var out bytes.Buffer
	if err = v.Download(ctx, scope, u.ID, &out); err != nil || !bytes.Equal(out.Bytes(), data) {
		t.Fatal("download", err)
	}
	files, _ := os.ReadDir(cfg.Directory)
	for _, file := range files {
		raw, err := os.ReadFile(filepath.Join(cfg.Directory, file.Name()))
		if err != nil || bytes.Contains(raw, data[:64]) {
			t.Fatal("plaintext on disk")
		}
		if len(raw) > len(data) {
			raw[len(raw)/2] ^= 1
			if err = os.WriteFile(filepath.Join(cfg.Directory, file.Name()), raw, 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	if v.Download(ctx, scope, u.ID, io.Discard) == nil {
		t.Fatal("tamper not detected")
	}
	if _, err = v.Progress(ctx, scope, "../escape"); err == nil {
		t.Fatal("untrusted key")
	}
}
func TestStagedPolicy(t *testing.T) {
	ctx := t.Context()
	cfg, scope := settings(t)
	now := time.Now()
	cfg.Clock = func() time.Time { return now }
	cfg.MaxBytes = 64
	fail := true
	cfg.Scan = func(_ context.Context, in io.Reader) error {
		if fail {
			return fmt.Errorf("scanner denied")
		}
		_, err := io.Copy(io.Discard, in)
		return err
	}
	v, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()
	stage := func(body, typ string) Upload {
		t.Helper()
		n := int64(len(body))
		u, err := v.Begin(ctx, scope, n, typ)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := v.Append(ctx, scope, u.ID, 0, strings.NewReader(body), n); err != nil {
			t.Fatal(err)
		}
		return u
	}
	if _, err = v.Begin(ctx, scope, 65, "text/plain"); err == nil {
		t.Fatal("oversize")
	}
	x := stage("unsafe", "text/plain")
	if _, err = v.Finish(ctx, scope, x.ID); err == nil {
		t.Fatal("failed scanner")
	}
	meta, _ := v.Progress(ctx, scope, x.ID)
	if meta.State != "quarantine" || v.Publish(ctx, scope, x.ID) == nil {
		t.Fatal("quarantine bypass")
	}
	fail = false
	y := stage("fake", "image/png")
	if _, err = v.Finish(ctx, scope, y.ID); err == nil {
		t.Fatal("fake type")
	}
	z := stage("clean", "text/plain")
	if _, err = v.Finish(ctx, scope, z.ID); err != nil {
		t.Fatal(err)
	}
	if err = v.Publish(ctx, scope, z.ID); err != nil {
		t.Fatal(err)
	}
	copy := stage("clean", "text/plain")
	if result, err := v.Finish(ctx, scope, copy.ID); err == nil || result.State != "duplicate" {
		t.Fatal("duplicate accepted", err)
	}
	_ = stage("orphan", "text/plain")
	now = now.Add(48 * time.Hour)
	if n, err := v.Prune(ctx, scope, 24*time.Hour); err != nil || n != 4 {
		t.Fatal("cleanup", n, err)
	}
	if err = v.Download(ctx, scope, z.ID, io.Discard); err != nil {
		t.Fatal("pruned committed blob")
	}
}
func TestUploadRace(t *testing.T) {
	cfg, s := settings(t)
	v, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()
	u, err := v.Begin(t.Context(), s, 4, "text/plain")
	if err != nil {
		t.Fatal(err)
	}
	var won atomic.Int32
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if _, err := v.Append(t.Context(), s, u.ID, 0, strings.NewReader("part"), 4); err == nil {
				won.Add(1)
			}
		})
	}
	wg.Wait()
	if won.Load() != 1 {
		t.Fatal(won.Load())
	}
}

func TestAttachmentCommit(t *testing.T) {
	ctx := t.Context()
	cfg, s := settings(t)
	var committed string
	cfg.Finalize = func(_ context.Context, _ Scope, u Upload, op string) bool {
		if op == "prune" {
			return committed != u.ID
		}
		return committed == u.ID && u.Digest != ""
	}
	v, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()
	if other, err := Open(cfg); err == nil {
		other.Close()
		t.Fatal("two storage owners")
	}
	u, err := v.Begin(ctx, s, 2, "text/plain")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = v.Append(ctx, s, u.ID, 0, strings.NewReader("ok"), 2); err != nil {
		t.Fatal(err)
	}
	if _, err = v.Finish(ctx, s, u.ID); err != nil {
		t.Fatal(err)
	}
	if v.Publish(ctx, s, u.ID) == nil {
		t.Fatal("uncommitted parent")
	}
	committed = u.ID
	if n, err := v.Prune(ctx, s, time.Nanosecond); err != nil || n != 0 {
		t.Fatal("staged record pruned")
	}
	if err = v.Publish(ctx, s, u.ID); err != nil {
		t.Fatal(err)
	}
	committed = ""
	if v.Download(ctx, s, u.ID, io.Discard) == nil {
		t.Fatal("revoked link")
	}
}
func TestScannerIsolation(t *testing.T) {
	cfg, s := settings(t)
	start, stop := make(chan struct{}), make(chan struct{})
	cfg.Scan = func(_ context.Context, r io.Reader) error {
		close(start)
		<-stop
		_, err := io.Copy(io.Discard, r)
		return err
	}
	v, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()
	u, _ := v.Begin(t.Context(), s, 2, "text/plain")
	if _, err := v.Append(t.Context(), s, u.ID, 0, strings.NewReader("hi"), 2); err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() { _, err := v.Finish(t.Context(), s, u.ID); result <- err }()
	<-start
	done := make(chan error, 1)
	go func() { _, err := v.Begin(t.Context(), s, 12, "text/plain"); done <- err }()
	select {
	case err := <-done:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(time.Second):
		t.Error("slow scanner blocks other uploads")
	}
	close(stop)
	if err := <-result; err != nil {
		t.Fatal(err)
	}
}

func TestContentInspection(t *testing.T) {
	cfg, s := settings(t)
	v, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()
	upload := func(body, typ string, want bool) {
		t.Helper()
		n := int64(len(body))
		u, err := v.Begin(t.Context(), s, n, typ)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = v.Append(t.Context(), s, u.ID, 0, strings.NewReader(body), n); err != nil {
			t.Fatal(err)
		}
		m, err := v.Finish(t.Context(), s, u.ID)
		if (err == nil) != want {
			t.Fatal("content inspection", typ, m.State)
		}
	}
	upload("\x89PNG\r\n\x1a\nonly magic", "image/png", false)
	upload("%PDF-1.7\npartial document", "application/pdf", false)
	upload(strings.Repeat("A", 1000)+"\x00", "text/plain", false)
	var img bytes.Buffer
	if err = png.Encode(&img, image.NewRGBA(image.Rect(0, 0, 5, 5))); err != nil {
		t.Fatal(err)
	}
	upload(img.String(), "image/png", true)
}
