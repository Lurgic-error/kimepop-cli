package store_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"io"
	"strings"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestComplianceEvidence(t *testing.T) {
	evidenceContract(t, "sqlite", ":memory:")
	postgresContract(t, evidenceContract)
}

func evidenceContract(t *testing.T, driver, dsn string) {
	ctx := t.Context()
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	db, err := store.Open(ctx, driver, dsn, nil, store.WithScope("north", "sales"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	report, ok := any(db).(interface {
		ComplianceEvidence(context.Context, io.Writer, ed25519.PrivateKey) error
		VerifyEvidence(context.Context, io.Reader, ed25519.PublicKey) error
	})
	if !ok {
		t.Fatal("no compliance package")
	}
	if err = db.Transaction(ctx, func(tx app.Tx) error {
		for _, actor := range []string{"synthetic-approver", "synthetic-requester", "synthetic-subject"} {
			if err := tx.Audit(app.Event{EventID: rand.Text(), Module: "auth", ID: "synthetic-subject", Actor: app.Record{"userId": actor}, EventName: "IAM_AUTH_ACCESS_APPROVE_GRANT", Metadata: app.Record{"requestedBy": "synthetic-requester"}}); err != nil {
				return err
			}
		}
		return tx.Audit(app.Event{Module: "auth", ID: "synthetic-subject", EventName: "IAM_AUTH_ACCESS_EMERGENCY_ACCESS", EventID: rand.Text(), Reason: "synthetic-ticket"})
	}); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err = report.ComplianceEvidence(ctx, &out, priv); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out.String(), "synthetic") {
		t.Fatal("private data in report")
	}
	var pack struct {
		Report struct {
			Events, Approvals, Conflicts, Emergency int
			Findings                                []string
		}
	}
	if json.Unmarshal(out.Bytes(), &pack) != nil || pack.Report.Events != 4 || pack.Report.Approvals != 3 || pack.Report.Conflicts != 2 || pack.Report.Emergency != 1 || len(pack.Report.Findings) != 3 {
		t.Fatal("incorrect report")
	}
	verify := func(raw string, want bool) {
		t.Helper()
		if err := report.VerifyEvidence(ctx, strings.NewReader(raw), pub); (err == nil) != want {
			t.Fatal("unexpected verification", err)
		}
	}
	verify(out.String(), true)
	verify(strings.Replace(out.String(), `"conflicts":2`, `"conflicts":0`, 1), false)
	if _, err = db.ExecContext(ctx, "DELETE FROM kp_audit WHERE module='auth'"); err != nil {
		t.Fatal(err)
	}
	verify(out.String(), false)
}
