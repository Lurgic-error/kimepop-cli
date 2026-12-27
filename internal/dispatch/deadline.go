package dispatch

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/hex"
	"net/http"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// DeadlineReceiptsDDL keeps fresh and previously installed ledgers identical.
const DeadlineReceiptsDDL = `CREATE TABLE IF NOT EXISTS kp_deadline_receipts (
 id TEXT PRIMARY KEY, state TEXT NOT NULL, attempts INTEGER NOT NULL, receipt TEXT NOT NULL)`

// The worker owns this ledger in its own service database. No message body,
// record identifier, destination URL or credential is retained here.
func InstallDeadlineReceipts(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, DeadlineReceiptsDDL)
	return err
}

// NotifyDeadline checks the lease and current case immediately before each send.
// After a lost response, the gateway must deduplicate the same idempotency key.
// A provider receipt proves acceptance only, never that a human saw the notice.
func NotifyDeadline(ctx context.Context, db *sql.DB, rule schema.DeadlineNotification, module, record string, due, now time.Time, current func() bool, send Sender) error {
	if !rule.Valid() || module == "" || record == "" || due.IsZero() || current == nil || send == nil {
		return errDelivery
	}
	if !now.After(due) {
		return nil
	}
	text := "Deadline passed. Review the overdue queue."
	if rule.Template == "follow-up" {
		text = "Follow-up needed. Check the overdue queue."
	}
	recipients := []string{rule.Team}
	if rule.Escalation != "" && !now.Before(due.Add(time.Duration(rule.After)*time.Minute)) {
		recipients = append(recipients, rule.Escalation)
	}
	for i, team := range recipients {
		if !current() {
			return nil
		}
		id := fingerprint("workflow-checks", module, record, due.UTC(), team, i, rule.Template)
		if rule.From != "" {
			id = fingerprint("workflow-checks", module, record, due.UTC(), team, i, rule.Template, rule.From, rule.To)
		}
		if _, err := db.ExecContext(ctx, "INSERT INTO kp_deadline_receipts(id,state,attempts,receipt) VALUES($1,'queued',0,'') ON CONFLICT(id) DO NOTHING", id); err != nil {
			return err
		}
		if !current() {
			return nil
		}
		res, err := db.ExecContext(ctx, "UPDATE kp_deadline_receipts SET state='dispatched', attempts=attempts+1 WHERE id=$1 AND state IN ('queued','dispatched')", id)
		if err != nil {
			return err
		}
		count, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if count == 0 {
			continue
		}
		if i > 0 {
			text = "Escalation. " + text
		}
		receipt, err := send(ctx, Notice{ID: id, Tenant: "workflow-checks", Recipient: team, Channel: "webhook", Body: text})
		if err != nil || !safeID.MatchString(receipt) {
			return errDelivery
		}
		if _, err = db.ExecContext(ctx, "UPDATE kp_deadline_receipts SET state='accepted',receipt=$2 WHERE id=$1 AND state='dispatched'", id, receipt); err != nil {
			return err
		}
	}
	return nil
}

// DeadlineGateway uses the operator's trust bundle only for this destination.
// An absent bundle uses the system roots. Never fall back on malformed PEM.
func DeadlineGateway(endpoint string, key, roots []byte) (Sender, error) {
	client := Publisher{Endpoints: []string{endpoint}, KeyID: "deadline", Key: key, Timeout: 5 * time.Second}
	if roots != nil {
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(roots) {
			return nil, errDelivery
		}
		client.Transport = &http.Transport{DisableKeepAlives: true, MaxResponseHeaderBytes: 16 << 10, TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS13, RootCAs: pool}}
	}
	return client.Gateway(endpoint, "workflow-checks", "webhook"), nil
}

// ConfirmDeadline accepts a delivery assertion from the gateway. This key is
// separate from the outbound webhook key. Confirmation is idempotent and does
// not indicate that a person read or acted on the notice.
func ConfirmDeadline(ctx context.Context, db *sql.DB, key []byte, id, receipt, signature string) error {
	if len(key) < 32 || len(id) != 64 || !safeID.MatchString(id) || !safeID.MatchString(receipt) || len(signature) != 64 {
		return errDelivery
	}
	proof, err := hex.DecodeString(signature)
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("kimepop-delivered-v1\n" + id + "\n" + receipt))
	if err != nil || !hmac.Equal(mac.Sum(nil), proof) {
		return errDelivery
	}
	result, err := db.ExecContext(ctx, "UPDATE kp_deadline_receipts SET state='confirmed' WHERE id=$1 AND receipt=$2 AND state IN ('accepted','confirmed')", id, receipt)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil || count != 1 {
		return errDelivery
	}
	return nil
}
