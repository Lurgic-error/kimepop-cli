package documents

import (
	"archive/zip"
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/xml"
	"image/png"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func sample() (Template, Input) {
	return Template{Name: "receipt", Version: 2, Kind: "receipt", Organization: "Example Group", Header: "Official copy", Footer: "Service desk", Watermark: "SAMPLE", Title: "Receipt", Blocks: []Block{{Text: "Received from {{name}}"}, {Text: "Thank you", If: "paid"}, {Text: "Do not show", If: "hidden"}}, Columns: []string{"item", "amount"}, Signature: "Officer"},
		Input{Number: "REF-203", Fields: map[string]string{"name": "A & <B>", "paid": "true"}, Rows: [][]string{{"Line A", "0.10"}, {"=formula", "0.20"}}}
}
func TestDocumentOutput(t *testing.T) {
	p := Operator{ID: "staff", Tenant: "one", Grants: []string{"generate", "sign"}}
	tpl, input := sample()
	for _, kind := range []string{"receipt", "certificate", "licence", "invoice", "letter"} {
		tpl.Kind = kind
		batch, err := tpl.Batch(p, "one", "html", []Input{input, input})
		if err != nil || len(batch) != 2 || !strings.Contains(string(batch[0]), "A &amp; &lt;B&gt;") || strings.Contains(string(batch[0]), "Do not show") {
			t.Fatal(kind, err)
		}
	}
	tpl.Kind = "receipt"
	for _, format := range []string{"pdf", "docx", "xlsx", "csv", "html"} {
		data, err := tpl.Render(p, "one", format, input)
		if err != nil {
			t.Fatal(format, err)
		}
		if dir := os.Getenv("KIMEPOP_SAMPLE_OUTPUT"); dir != "" {
			if err := os.WriteFile(filepath.Join(dir, "sample."+format), data, 0600); err != nil {
				t.Fatal(err)
			}
		}
		switch format {
		case "pdf":
			if !bytes.HasPrefix(data, []byte("%PDF-")) || !bytes.Contains(data, []byte("%%EOF")) {
				t.Fatal("PDF")
			}
		case "docx", "xlsx":
			z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
			if err != nil {
				t.Fatal(err)
			}
			var body string
			for _, file := range z.File {
				f, _ := file.Open()
				raw, _ := io.ReadAll(f)
				f.Close()
				reader := xml.NewDecoder(bytes.NewReader(raw))
				for {
					_, err := reader.Token()
					if err == io.EOF {
						break
					}
					if err != nil {
						t.Fatal(file.Name, err)
					}
				}
				body += string(raw)
			}
			if !strings.Contains(body, "A &amp; &lt;B&gt;") || !strings.Contains(body, "Line A") || strings.Contains(body, "<f>") {
				t.Fatal("missing content or unsafe formula")
			}
		case "csv":
			if !strings.Contains(string(data), "'=formula") {
				t.Fatal("unsafe CSV")
			}
		case "html":
			for _, field := range []string{"Example Group", "Official copy", "REF-203", "Thank you", "Officer", "SAMPLE", "Service desk", "Line A", "0.20"} {
				if !strings.Contains(string(data), field) {
					t.Fatal(field)
				}
			}
		}
	}
	p.Grants = []string{"generate"}
	if _, err := tpl.Render(p, "one", "pdf", input); err == nil {
		t.Fatal("unapproved signature")
	}
	tpl.Signature = ""
	if _, err := tpl.Render(p, "another", "pdf", input); err == nil {
		t.Fatal("cross-tenant render")
	}
	delete(input.Fields, "name")
	if _, err := tpl.Render(p, "one", "html", input); err == nil {
		t.Fatal("unresolved template field")
	}
}
func TestPublicProof(t *testing.T) {
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	now := time.Now()
	body := []byte("signed example")
	token, err := (Signer{Key: key, KeyID: "k1", Issuer: "one"}).Issue("DOC-1", 1, body, now, now.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	qr, err := CodeImage("qr", token)
	if err != nil {
		t.Fatal(err)
	}
	bar, err := CodeImage("code128", "DOC-1")
	if err != nil {
		t.Fatal(err)
	}
	if dir := os.Getenv("KIMEPOP_SAMPLE_OUTPUT"); dir != "" {
		for name, data := range map[string][]byte{"proof.png": qr, "proof.txt": []byte(token), "reference.png": bar} {
			if err := os.WriteFile(filepath.Join(dir, name), data, 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, img := range [][]byte{qr, bar} {
		if _, err := png.Decode(bytes.NewReader(img)); err != nil {
			t.Fatal(err)
		}
	}
	trust := Trust{Issuer: "one", Keys: map[string]ed25519.PublicKey{"k1": pub}}
	api := trust.PublicHandler()
	for _, data := range []string{"signed example", "tampered"} {
		r := httptest.NewRequest("POST", "/verify", strings.NewReader(data))
		r.Header.Set("X-Document-Proof", token)
		response := httptest.NewRecorder()
		api.ServeHTTP(response, r)
		if (response.Code == 200) != (data == "signed example") || strings.Contains(response.Body.String(), "signed example") || strings.Contains(response.Body.String(), token) {
			t.Fatal("proof endpoint", response.Code)
		}
	}
}

func TestTemplateHistory(t *testing.T) {
	tpl, in := sample()
	h := Templates{Tenant: "one"}
	p := Operator{ID: "reviewer", Tenant: "one", Grants: []string{"publishTemplate", "generate", "sign"}}
	if h.Publish(p, tpl, "reviewer") == nil {
		t.Fatal("self-approved signature")
	}
	if err := h.Publish(p, tpl, "maker"); err != nil {
		t.Fatal(err)
	}
	if h.Publish(p, tpl, "maker") == nil {
		t.Fatal("replaced existing version")
	}
	tpl.Columns[0] = "updated heading"
	tpl.Version++
	if err := h.Publish(p, tpl, "maker"); err != nil {
		t.Fatal(err)
	}
	for _, version := range []int{2, 3} {
		raw, err := h.Render(p, "receipt", version, "html", in)
		if err != nil || strings.Contains(string(raw), "updated heading") != (version == 3) {
			t.Fatal("lost template", err)
		}
	}
	p.Tenant = "west"
	if _, err := h.Render(p, "receipt", 3, "html", in); err == nil {
		t.Fatal("cross-tenant template")
	}
}
