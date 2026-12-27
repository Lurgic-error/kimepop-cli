//go:build assurance

package documents

import (
	"bytes"
	"context"
	"os/exec"
	"strings"
	"testing"
)

func TestLiveRecognition(t *testing.T) {
	tool, err := exec.LookPath("tesseract")
	if err != nil {
		t.Fatal(err)
	}
	tpl, in := sample()
	data, err := tpl.Render(Operator{ID: "user", Tenant: "one", Grants: []string{"generate", "sign"}}, "one", "pdf", in)
	if err != nil {
		t.Fatal(err)
	}
	raster := exec.CommandContext(t.Context(), "pdftoppm", "-png", "-singlefile", "-r", "150", "-")
	raster.Stdin = bytes.NewReader(data)
	image, err := raster.Output()
	if err != nil {
		t.Fatal(err)
	}
	scan := Tesseract(tool, func(_ context.Context, id string) ([]byte, error) { return image, nil })
	if _, err := scan(t.Context(), "sample", "bad"); err == nil {
		t.Fatal("wrong digest")
	}
	text, err := scan(t.Context(), "sample", contentHash(image))
	if err != nil || !strings.Contains(text, "Receipt") || !strings.Contains(text, "Official") {
		t.Fatal("recognition failed", err)
	}
}
