package documents

import (
	"bytes"
	"context"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"os/exec"
	"path/filepath"
	"time"
)

// Tesseract accepts only an operator-selected executable and already
// authorized, scanned image bytes. Run it in a resource-limited worker.
func Tesseract(tool string, load func(context.Context, string) ([]byte, error)) Recognizer {
	return func(ctx context.Context, id, digest string) (string, error) {
		if !filepath.IsAbs(tool) || load == nil || !code.MatchString(id) {
			return "", errDocument
		}
		data, err := load(ctx, id)
		if err != nil || len(data) > 16<<20 || contentHash(data) != digest {
			return "", errDocument
		}
		info, format, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil || format != "png" && format != "jpeg" || info.Height <= 0 || info.Width <= 0 || info.Width > 16000000/info.Height {
			return "", errDocument
		}
		ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, tool, "stdin", "stdout", "-l", "eng")
		cmd.Env = []string{"OMP_THREAD_LIMIT=1"}
		cmd.Stdin = bytes.NewReader(data)
		dst := new(limitedText)
		cmd.Stdout = dst
		if err := cmd.Run(); err != nil {
			return "", errDocument
		}
		return dst.data.String(), nil
	}
}

type limitedText struct{ data bytes.Buffer }

func (l *limitedText) Write(b []byte) (int, error) {
	if l.data.Len()+len(b) > 1<<20 {
		return 0, errDocument
	}
	return l.data.Write(b)
}
