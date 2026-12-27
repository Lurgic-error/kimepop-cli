package core

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// A provider publishes only an affirmative verdict for one immutable file.
// No upload, request header, design field or client clock supplies trust.
// Operators mount a local directory and replace or remove receipts atomically.
type localDocumentReceipts struct{}

var receiptFile = regexp.MustCompile("^[A-Z2-7]{26}$")
var receiptDigest = regexp.MustCompile("^[a-f0-9]{64}$")

func (localDocumentReceipts) Verified(kind string, ref app.DocumentRef, at time.Time) bool {
	dir := os.Getenv("KIMEPOP_DOCUMENT_RECEIPTS")
	audience := os.Getenv("KIMEPOP_DOCUMENT_AUDIENCE")
	if (kind != "scan" && kind != "signature") || !filepath.IsAbs(dir) || !receiptFile.MatchString(ref.File) || !receiptDigest.MatchString(ref.Digest) {
		return false
	}
	for _, s := range []string{audience, ref.Module, ref.Record} {
		if s == "" || len(s) > 256 || strings.ContainsAny(s, "\r\n\x00") {
			return false
		}
	}
	key := func(role string) []byte {
		b, err := base64.StdEncoding.DecodeString(os.Getenv("KIMEPOP_DOCUMENT_" + role + "_KEY"))
		if err != nil || len(b) != ed25519.PublicKeySize {
			return nil
		}
		return b
	}
	scan, signature := key("SCAN"), key("SIGNATURE")
	pub := scan
	if kind == "signature" {
		pub = signature
	}
	if pub == nil || bytes.Equal(scan, signature) {
		return false
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return false
	}
	defer root.Close()
	name := ref.File + "." + kind
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 256 {
		return false
	}
	f, err := root.Open(name)
	if err != nil {
		return false
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 257))
	if err != nil || len(raw) > 256 {
		return false
	}
	parts := strings.Fields(string(raw))
	if len(parts) != 3 {
		return false
	}
	from, e1 := strconv.ParseInt(parts[0], 10, 64)
	until, e2 := strconv.ParseInt(parts[1], 10, 64)
	sig, e3 := base64.StdEncoding.DecodeString(parts[2])
	if e1 != nil || e2 != nil || e3 != nil || from <= 0 || at.Unix() < from || at.Unix() >= until {
		return false
	}
	message := strings.Join([]string{"kimepop-document-v1", kind, audience, ref.Module, ref.Record, ref.File, ref.Digest, parts[0], parts[1]}, "\n")
	return ed25519.Verify(ed25519.PublicKey(pub), []byte(message), sig)
}
