package dispatch

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	_ "modernc.org/sqlite"
	"testing"
	"time"
)

func TestOverdueReceiptAndEscalation(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	ctx := t.Context()
	if _, err = db.Exec("CREATE TABLE kp_records(module TEXT,id TEXT,data TEXT); INSERT INTO kp_records VALUES('casework','one','{}')"); err != nil {
		t.Fatal(err)
	}
	if err = InstallDeadlineReceipts(ctx, db); err != nil {
		t.Fatal(err)
	}
	n := schema.DeadlineNotification{Team: "review", Template: "overdue", Escalation: "supervisor", After: 30}
	now := time.Date(2026, 1, 8, 12, 0, 0, 0, time.UTC)
	due := now.Add(-time.Minute)
	current := true
	calls := []Notice{}
	sender := func(_ context.Context, msg Notice) (string, error) {
		calls = append(calls, msg)
		if len(calls) == 1 {
			return "", errDelivery
		}
		return "receipt", nil
	}
	process := func(at time.Time) error {
		return NotifyDeadline(ctx, db, n, "casework", "one", due, at, func() bool { return current }, sender)
	}
	if err = process(now); err == nil {
		t.Fatal("missing receipt")
	}
	if err = process(now); err != nil {
		t.Fatal(err)
	}
	if err = process(now); err != nil || len(calls) != 2 || calls[0].ID != calls[1].ID {
		t.Fatal("retry", err)
	}
	if err = process(due.Add(30*time.Minute - time.Second)); err != nil || len(calls) != 2 {
		t.Fatal("early escalation", err)
	}
	current = false
	if err = process(due.Add(30 * time.Minute)); err != nil || len(calls) != 2 {
		t.Fatal("resolved escalation", err)
	}
	current = true
	if err = process(due.Add(30 * time.Minute)); err != nil || len(calls) != 3 || calls[2].Recipient != "supervisor" || calls[2].ID == calls[0].ID {
		t.Fatal("escalation", err)
	}
	var accepted int
	if err = db.QueryRow("SELECT count(*) FROM kp_deadline_receipts WHERE state='accepted'").Scan(&accepted); err != nil || accepted != 2 {
		t.Fatal(accepted, err)
	}

	key := []byte("0123456789abcdef0123456789abcdef")
	sig := hmac.New(sha256.New, key)
	sig.Write([]byte("kimepop-delivered-v1\n" + calls[0].ID + "\nreceipt"))
	proof := hex.EncodeToString(sig.Sum(nil))
	if ConfirmDeadline(ctx, db, key, calls[2].ID, "receipt", proof) == nil || ConfirmDeadline(ctx, db, key, calls[0].ID, "wrong", proof) == nil {
		t.Fatal("accepted wrong proof")
	}
	for range 2 {
		if err = ConfirmDeadline(ctx, db, key, calls[0].ID, "receipt", proof); err != nil {
			t.Fatal(err)
		}
	}
	if err = process(due.Add(time.Hour)); err != nil || len(calls) != 3 {
		t.Fatal("replayed a confirmed notice")
	}
	if err = db.QueryRow("SELECT count(*) FROM kp_deadline_receipts WHERE state='confirmed'").Scan(&accepted); err != nil || accepted != 1 {
		t.Fatal(accepted, err)
	}
}
