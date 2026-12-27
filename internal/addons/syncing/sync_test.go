package syncing

import (
	"errors"
	"testing"
)

func TestScopedFeed(t *testing.T) {
	var f Feed
	d := Device{"tenant", "person", "phone"}
	if f.Register(d) != nil || f.Register(d) == nil {
		t.Fatal("registration")
	}
	granted := true
	permit := func(a Device, collection, id string, write bool) bool {
		return a == d && (collection == "sites" || collection == "attachments") && granted
	}
	ch := Change{Submission: "s", Collection: "sites", ID: "x", Body: []byte("one"), Attachments: []string{"blob"}}
	if f.Push(d, ch, Reject, permit) != nil {
		t.Fatal("first write")
	}
	if f.Push(d, ch, Reject, permit) != nil {
		t.Fatal("idempotency")
	}
	ch.Body = []byte("other")
	if f.Push(d, ch, Reject, permit) == nil {
		t.Fatal("payload conflict")
	}
	ch.Submission = "two"
	if !errors.Is(f.Push(d, ch, Reject, permit), ErrConflict) || f.Push(d, ch, KeepServer, permit) != nil {
		t.Fatal("policy")
	}
	ch = Change{Submission: "end", Collection: "sites", ID: "x", Base: 1, Deleted: true}
	if f.Push(d, ch, Reject, permit) != nil {
		t.Fatal("delete")
	}
	page, cursor, err := f.Pull(d, "sites", 0, 1, permit)
	if err != nil || len(page) != 1 || cursor != 1 || string(page[0].Body) != "one" || page[0].Attachments[0] != "blob" {
		t.Fatal(page, cursor, err)
	}
	page, cursor, err = f.Pull(d, "sites", cursor, 1, permit)
	if err != nil || cursor != 2 || len(page) != 1 || !page[0].Deleted {
		t.Fatal("resume")
	}
	granted = false
	if page, _, _ := f.Pull(d, "sites", 0, 10, permit); len(page) != 0 {
		t.Fatal("stale permission")
	}
	if f.Push(d, ch, Reject, permit) == nil || f.Revoke(d) != nil {
		t.Fatal("revalidation")
	}
	granted = true
	if _, _, err = f.Pull(d, "sites", 0, 1, permit); err == nil || len(f.History()) < 4 {
		t.Fatal("revocation")
	}
}
