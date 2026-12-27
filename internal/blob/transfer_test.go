package blob

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSignedTransfer(t *testing.T) {
	cfg, s := settings(t)
	now := time.Now().UTC()
	cfg.Clock = func() time.Time { return now }
	v, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()
	ctx := t.Context()
	u, err := v.Begin(ctx, s, 4, "text/plain")
	if err != nil {
		t.Fatal(err)
	}
	key := make([]byte, 32)
	rand.Read(key)
	links := Links{Vault: v, SigningKey: key, Origin: "https://service.invalid"}
	raw, err := links.Sign(ctx, s, u.ID, "PUT", 0, 4, time.Minute)
	if err != nil || !strings.HasPrefix(raw, "https://service.invalid/") || strings.Contains(raw, "alice") {
		t.Fatal("link")
	}
	transfer := func(scope Scope, method, url string, ok bool) string {
		t.Helper()
		req := httptest.NewRequest(method, url, nil)
		if method == "PUT" {
			req = httptest.NewRequest(method, url, strings.NewReader("test"))
		}
		var out bytes.Buffer
		if err := links.Transfer(req, scope, &out); (err == nil) != ok {
			t.Fatal(method, ok, err)
		}
		return out.String()
	}
	wrong := s
	wrong.Actor = "mal"
	transfer(wrong, "PUT", raw, false)
	transfer(s, "GET", raw, false)
	transfer(s, "PUT", raw+"&other=1", false)
	transfer(s, "PUT", raw, true)
	transfer(s, "PUT", raw, false)
	if _, err := v.Finish(ctx, s, u.ID); err != nil {
		t.Fatal(err)
	}
	if err := v.Publish(ctx, s, u.ID); err != nil {
		t.Fatal(err)
	}
	raw, err = links.Sign(ctx, s, u.ID, "GET", 0, 0, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if transfer(s, "GET", raw, true) != "test" {
		t.Fatal("wrong bytes")
	}
	now = now.Add(time.Minute)
	transfer(s, "GET", raw, false)
}
func TestProviderObjects(t *testing.T) {
	for _, provider := range []string{"s3", "minio", "azure", "gcs"} {
		t.Run(provider, func(t *testing.T) {
			data := []byte("object")
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/bucket/file" || r.URL.Query().Get("grant") != r.Method {
					t.Error("wrong provider path")
				}
				switch r.Method {
				case "GET":
					w.Write(data)
				case "PUT":
					if r.ContentLength != 6 {
						t.Error("missing size")
					}
					if provider == "azure" && r.Header.Get("x-ms-blob-type") != "BlockBlob" {
						t.Error("not a block blob")
					}
					b, _ := io.ReadAll(r.Body)
					if !bytes.Equal(data, b) {
						t.Error("wrong upload")
					}
					w.WriteHeader(201)
				case "DELETE":
					w.WriteHeader(204)
				default:
					t.Error(r.Method)
				}
			}))
			defer server.Close()
			r := Remote{Provider: provider, Origin: server.URL, Transport: server.Client().Transport, Authorize: func(_ context.Context, key, method string) (string, error) {
				return server.URL + "/bucket/" + key + "?grant=" + method, nil
			}}
			ctx := t.Context()
			if err := r.Put(ctx, "file", bytes.NewReader(data), 6); err != nil {
				t.Fatal(err)
			}
			var out bytes.Buffer
			if err := r.Get(ctx, "file", &out, 6); err != nil || !bytes.Equal(out.Bytes(), data) {
				t.Fatal(err)
			}
			if err := r.Get(ctx, "file", io.Discard, 2); err == nil {
				t.Fatal("size bypass")
			}
			if err := r.Delete(ctx, "file"); err != nil {
				t.Fatal(err)
			}
			if err := r.Get(ctx, "../file", io.Discard, 6); err == nil {
				t.Fatal("invalid key")
			}
			r.Origin = "https://elsewhere.invalid"
			if err := r.Get(ctx, "file", io.Discard, 6); err == nil {
				t.Fatal("signed URL origin bypass")
			}
		})
	}
}
func TestThumbnail(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 120, 60))
	img.Set(0, 0, color.White)
	var src, dst bytes.Buffer
	png.Encode(&src, img)
	if err := Thumbnail(&dst, bytes.NewReader(src.Bytes()), 24); err != nil {
		t.Fatal(err)
	}
	got, err := png.Decode(&dst)
	if err != nil || got.Bounds().Dx() != 24 || got.Bounds().Dy() != 12 {
		t.Fatal(err)
	}
	if Thumbnail(io.Discard, strings.NewReader("not an image"), 128) == nil {
		t.Fatal("invalid image")
	}
}
func TestClamd(t *testing.T) {
	path := filepath.Join(t.TempDir(), "scan")
	l, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	for _, reply := range []string{"stream: OK\x00", "stream: fixture FOUND\x00", "error\x00"} {
		done := make(chan bool, 1)
		go func() {
			conn, err := l.Accept()
			if err != nil {
				done <- false
				return
			}
			defer conn.Close()
			raw := make([]byte, 10)
			io.ReadFull(conn, raw)
			var body bytes.Buffer
			for {
				var n uint32
				if binary.Read(conn, binary.BigEndian, &n) != nil {
					done <- false
					return
				}
				if n == 0 {
					break
				}
				io.CopyN(&body, conn, int64(n))
			}
			io.WriteString(conn, reply)
			done <- string(raw) == "zINSTREAM\x00" && body.String() == "synthetic"
		}()
		err := Clamd(path)(t.Context(), strings.NewReader("synthetic"))
		if (err == nil) != (reply == "stream: OK\x00") || !<-done {
			t.Fatal(err)
		}
	}
}
