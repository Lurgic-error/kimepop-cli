package core

import (
	"crypto/ed25519"
	"encoding/base64"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSignedDocumentReceipts(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("KIMEPOP_DOCUMENT_RECEIPTS", dir)
	t.Setenv("KIMEPOP_DOCUMENT_AUDIENCE", "my-service")
	t.Setenv("KIMEPOP_DOCUMENT_SCAN_KEY", "")
	t.Setenv("KIMEPOP_DOCUMENT_SIGNATURE_KEY", "")
	now := time.Unix(1700000000, 0)
	ref := app.DocumentRef{Module: "request", Record: "abc", File: strings.Repeat("A", 26), Digest: strings.Repeat("1", 64)}
	proof := func(role string, r app.DocumentRef) bool { return (localDocumentReceipts{}).Verified(role, r, now) }
	if proof("scan", ref) {
		t.Fatal("missing receipt")
	}
	for _, role := range []string{"scan", "signature"} {
		pub, private, err := ed25519.GenerateKey(nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Setenv("KIMEPOP_DOCUMENT_"+strings.ToUpper(role)+"_KEY", base64.StdEncoding.EncodeToString(pub))
		path := filepath.Join(dir, ref.File+"."+role)
		save := func(start, end string) {
			message := strings.Join([]string{"kimepop-document-v1", role, "my-service", ref.Module, ref.Record, ref.File, ref.Digest, start, end}, "\n")
			signature := base64.StdEncoding.EncodeToString(ed25519.Sign(private, []byte(message)))
			if err := os.WriteFile(path, []byte(start+" "+end+" "+signature), 0600); err != nil {
				t.Fatal(err)
			}
		}
		save("1700000000", "1700000100")
		if !proof(role, ref) {
			t.Fatal("valid proof denied", role)
		}
		for _, k := range []string{"module", "record", "file", "digest"} {
			other := ref
			switch k {
			case "module":
				other.Module = "different"
			case "record":
				other.Record = "other"
			case "file":
				other.File = "../escape"
			case "digest":
				other.Digest = strings.Repeat("0", 64)
			}
			if proof(role, other) {
				t.Fatal("proof reused across", k)
			}
		}
		save("1699999900", "1700000000")
		if proof(role, ref) {
			t.Fatal("expired")
		}
		save("1700000001", "1700000100")
		if proof(role, ref) {
			t.Fatal("future")
		}
	}
}
