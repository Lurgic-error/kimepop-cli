package documents

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"strings"
	"testing"
	"time"
)

func TestDocumentRegister(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	writer := Operator{ID: "writer", Tenant: "east", Grants: []string{"create", "edit", "read", "approve", "publish", "dispose", "confidential"}}
	checker := Operator{ID: "checker", Tenant: "east", Grants: []string{"edit", "read", "approve", "publish", "dispose", "hold", "confidential"}}
	book := Register{Tenant: "east", Prefix: "REF"}
	meta := Metadata{Title: "Synthetic", Class: "confidential", Category: "letter", KeepUntil: now.Add(24 * time.Hour), ReviewAt: now.Add(time.Hour), Expires: now.Add(8 * time.Hour)}
	id, err := book.Create(writer, now, meta)
	if err != nil || id != "REF-000001" {
		t.Fatal(id, err)
	}
	if _, err = book.Create(writer, now, Metadata{}); err == nil {
		t.Fatal("incomplete metadata")
	}
	action := func(p Operator, op string, ok bool) {
		t.Helper()
		err := book.Act(p, id, now, op, "documented")
		if (err == nil) != ok {
			t.Fatal(op, err)
		}
	}
	action(writer, "checkout", true)
	action(checker, "checkout", false)
	if book.CheckIn(checker, id, now, "file-a", strings.Repeat("a", 64), "intro") == nil {
		t.Fatal("lock bypass")
	}
	if err = book.CheckIn(writer, id, now, "file-a", strings.Repeat("a", 64), "intro"); err != nil {
		t.Fatal(err)
	}
	action(writer, "approve", false)
	action(checker, "approve", true)
	action(checker, "publish", true)
	outsider := Operator{ID: "reader", Tenant: "east", Grants: []string{"read"}}
	if _, err := book.Read(outsider, id, now); err == nil {
		t.Fatal("confidential read")
	}
	if _, err := book.Read(writer, id, now); err != nil {
		t.Fatal(err)
	}
	now = now.Add(2 * time.Hour)
	if due := book.Reviews(checker, now); len(due) != 1 || due[0] != id {
		t.Fatal(due)
	}
	action(checker, "unpublish", true)
	action(writer, "checkout", true)
	if err = book.CheckIn(writer, id, now, "file-b", strings.Repeat("b", 64), "second"); err != nil {
		t.Fatal(err)
	}
	diff, err := book.Compare(writer, id, now, 1, 2)
	if err != nil || !diff.ContentChanged || diff.Previous != "file-a" || diff.Current != "file-b" {
		t.Fatal(diff, err)
	}
	action(checker, "approve", true)
	action(checker, "publish", true)
	action(writer, "requestDisposal", false)
	action(checker, "hold", true)
	now = now.Add(48 * time.Hour)
	if _, err := book.Read(writer, id, now); err == nil {
		t.Fatal("expired read")
	}
	action(writer, "requestDisposal", false)
	action(checker, "releaseHold", true)
	action(writer, "requestDisposal", true)
	action(writer, "dispose", false)
	action(checker, "dispose", true)
	if len(book.Documents[id].Versions) != 0 || len(book.Disposals) != 2 || book.Documents[id].Status != "disposed" {
		t.Fatal("disposal")
	}
	if !book.HasEvent(id, "read", "writer") {
		t.Fatal("missing access log")
	}
}
func TestDocumentSearch(t *testing.T) {
	now := time.Now()
	p := Operator{ID: "maker", Tenant: "one", Grants: []string{"create", "read", "edit", "index", "restricted"}}
	b := Register{Tenant: "one", Prefix: "DOC"}
	id, err := b.Create(p, now, Metadata{Category: "notice", Class: "restricted", Title: "Record", KeepUntil: now.Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	if b.Act(p, id, now, "checkout", "update") != nil || b.CheckIn(p, id, now, "attachment", strings.Repeat("a", 64), "new") != nil {
		t.Fatal("setup")
	}
	if err := b.Index(t.Context(), p, id, now, func(_ context.Context, file, digest string) (string, error) {
		if file != "attachment" || len(digest) != 64 {
			t.Fatal("wrong blob")
		}
		return "First, second and third.", nil
	}); err != nil {
		t.Fatal(err)
	}
	if list := b.Search(p, now, "SECOND third"); len(list) != 1 || list[0] != id {
		t.Fatal(list)
	}
	if len(b.Search(p, now, "second missing")) != 0 {
		t.Fatal("not all search words matched")
	}
	p.Tenant = "two"
	if len(b.Search(p, now, "third")) != 0 {
		t.Fatal("cross-tenant index leak")
	}
}

func TestAuthenticity(t *testing.T) {
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	now := time.Now().UTC().Truncate(time.Second)
	cfg := Signer{Key: key, KeyID: "local", Issuer: "east"}
	token, err := cfg.Issue("REF-1", 1, []byte("verified"), now, now.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	keys := Trust{Issuer: "east", Keys: map[string]ed25519.PublicKey{"local": pub}}
	if claim, err := keys.Verify(token, []byte("verified"), now); err != nil || claim.Number != "REF-1" || claim.Revision != 1 {
		t.Fatal(claim, err)
	}
	if _, err = keys.Verify(token, []byte("tampered"), now); err == nil {
		t.Fatal("wrong bytes")
	}
	if _, err = keys.Verify(token, []byte("verified"), now.Add(time.Hour)); err == nil {
		t.Fatal("expired")
	}
	if _, err = keys.Verify(token+"x", []byte("verified"), now); err == nil {
		t.Fatal("invalid signature")
	}
	keys.Issuer = "other"
	if _, err = keys.Verify(token, []byte("verified"), now); err == nil {
		t.Fatal("wrong issuer")
	}
}
