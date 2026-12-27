package documents

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"io"
	"net/http"
	"time"

	"github.com/boombuler/barcode"
	"github.com/boombuler/barcode/code128"
	"github.com/boombuler/barcode/qr"
)

// CodeImage creates a separate machine-readable proof or reference label.
func CodeImage(kind, value string) ([]byte, error) {
	if len(value) == 0 || len(value) > 2048 {
		return nil, errDocument
	}
	var code barcode.Barcode
	var err error
	width, height := 1024, 1024
	switch kind {
	case "qr":
		code, err = qr.Encode(value, qr.M, qr.Auto)
	case "code128":
		if len(value) > 80 {
			return nil, errDocument
		}
		height = 180
		code, err = code128.Encode(value)
	default:
		return nil, errDocument
	}
	if err != nil {
		return nil, err
	}
	img, err := barcode.Scale(code, width, height)
	if err != nil {
		return nil, err
	}
	dst := image.NewGray(image.Rect(0, 0, width+128, height+128))
	draw.Draw(dst, dst.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	draw.Draw(dst, image.Rect(64, 64, width+64, height+64), img, image.Point{}, draw.Src)
	var buf bytes.Buffer
	if err = png.Encode(&buf, dst); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// PublicHandler verifies a detached proof without serving a document or
// disclosing registry data. Mount explicitly behind rate and body limits.
func (t Trust) PublicHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		if r.Method != "POST" {
			w.WriteHeader(405)
			return
		}
		h := sha256.New()
		n, err := io.Copy(h, http.MaxBytesReader(w, r.Body, 32<<20))
		tokens := r.Header.Values("X-Document-Proof")
		if err == nil && n > 0 && len(tokens) == 1 {
			if _, err = t.verifyDigest(tokens[0], hex.EncodeToString(h.Sum(nil)), time.Now()); err == nil {
				io.WriteString(w, `{"valid":true}`)
				return
			}
		}
		w.WriteHeader(400)
		io.WriteString(w, `{"valid":false}`)
	})
}
