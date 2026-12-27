package blob

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"image"
	_ "image/jpeg"
	"image/png"
	"io"
	"net"
	"path/filepath"
	"time"
	"unicode/utf8"
)

// Clamd speaks the streaming protocol over a trusted local Unix socket.
func Clamd(socket string) func(context.Context, io.Reader) error {
	return func(ctx context.Context, in io.Reader) error {
		if !filepath.IsAbs(socket) {
			return errBlob
		}
		ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		var dial net.Dialer
		conn, err := dial.DialContext(ctx, "unix", socket)
		if err != nil {
			return errBlob
		}
		defer conn.Close()
		stop := context.AfterFunc(ctx, func() { conn.Close() })
		defer stop()
		until, _ := ctx.Deadline()
		if conn.SetDeadline(until) != nil {
			return errBlob
		}
		if _, err = io.WriteString(conn, "zINSTREAM\x00"); err != nil {
			return errBlob
		}
		buf := make([]byte, 32<<10)
		for {
			n, err := in.Read(buf)
			if n > 0 {
				if binary.Write(conn, binary.BigEndian, uint32(n)) != nil {
					return errBlob
				}
				if _, e := conn.Write(buf[:n]); e != nil {
					return errBlob
				}
			}
			if err == io.EOF {
				break
			}
			if err != nil || n == 0 {
				return errBlob
			}
		}
		if binary.Write(conn, binary.BigEndian, uint32(0)) != nil {
			return errBlob
		}
		reply, err := bufio.NewReader(io.LimitReader(conn, 256)).ReadString(0)
		if err != nil || reply != "stream: OK\x00" {
			return errBlob
		}
		return nil
	}
}

// Thumbnail decodes bounded JPEG or PNG images and writes a PNG without
// the source image's metadata. It never enlarges a small original.
func Thumbnail(out io.Writer, in io.Reader, edge int) error {
	if edge < 1 || edge > 2048 {
		return errBlob
	}
	raw, err := io.ReadAll(io.LimitReader(in, (16<<20)+1))
	if err != nil || len(raw) > 16<<20 {
		return errBlob
	}
	c, kind, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || kind != "jpeg" && kind != "png" || c.Width <= 0 || c.Height <= 0 || c.Width > 16000000/c.Height {
		return errBlob
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return errBlob
	}
	largest := max(edge, c.Width, c.Height)
	w, h := max(1, c.Width*edge/largest), max(1, c.Height*edge/largest)
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			dst.Set(x, y, src.At(x*c.Width/w, y*c.Height/h))
		}
	}
	return png.Encode(out, dst)
}

// Inspect the whole plaintext without placing unencrypted files on disk.
// PDF framing is a structural check only. It does not establish safety.
func inspectContent(m Upload, src io.Reader) error {
	switch m.Type {
	case "image/png", "image/jpeg":
		if m.Size > 16<<20 {
			return errBlob
		}
		raw, err := io.ReadAll(src)
		if err != nil {
			return err
		}
		c, kind, err := image.DecodeConfig(bytes.NewReader(raw))
		if err != nil || "image/"+kind != m.Type || c.Width <= 0 || c.Height <= 0 || c.Width > 16000000/c.Height {
			return errBlob
		}
		_, _, err = image.Decode(bytes.NewReader(raw))
		return err
	case "application/pdf":
		if m.Size < 20 {
			return errBlob
		}
		if _, err := io.CopyN(io.Discard, src, max(m.Size-1024, 0)); err != nil {
			return err
		}
		tail, err := io.ReadAll(src)
		if err != nil || !bytes.HasSuffix(bytes.TrimSpace(tail), []byte("%%EOF")) || !bytes.Contains(tail, []byte("startxref")) {
			return errBlob
		}
		return nil
	case "text/plain":
		reader := bufio.NewReader(src)
		for {
			r, n, err := reader.ReadRune()
			if err == io.EOF {
				return nil
			}
			if err != nil || r == utf8.RuneError && n == 1 || r == 0 {
				return errBlob
			}
		}
	default:
		return errBlob
	}
}
