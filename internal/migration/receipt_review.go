package migration

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"regexp"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/addons/adapters"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/go-sql-driver/mysql"
)

var errReceiptReview = errors.New("cannot verify expired receipts for this database")
var errChangedReceipts = errors.New("expired receipts changed, run migrate prune-receipts --preview again")

// ReviewReceipts preserves the older count-only and direct cleanup commands.
// An empty approval always uses a reader, including on a document repository.
func (p Project) ReviewReceipts(ctx context.Context, approval string, out io.Writer) error {
	action := "receipts"
	p.receiptReview = "preview"
	if approval != "" {
		if !regexp.MustCompile("^[0-9a-f]{64}$").MatchString(approval) {
			return errors.New("use the exact receipt review code")
		}
		p.receiptReview = approval
		action = "prune-receipts"
	}
	return p.Run(ctx, []string{action}, false, out)
}

func (p Project) approveReceipts(active, expired int, scope any, out io.Writer) (bool, error) {
	raw, err := json.Marshal([]any{"expired-request-receipts-v1", p.Name, p.Driver, p.Enterprise, scope})
	if err != nil {
		return false, errReceiptReview
	}
	code := digest(raw)
	if p.receiptReview != "preview" {
		if expired == 0 || p.receiptReview != code {
			return false, errChangedReceipts
		}
		return true, nil
	}
	fmt.Fprintln(out, "active", active, "expired", expired)
	if expired == 0 {
		fmt.Fprintln(out, "Nothing to prune.")
		return false, nil
	}
	fmt.Fprintf(out, "Preview only. Remove %d expired request receipts for %s (%s).\n", expired, p.Name, p.Driver)
	fmt.Fprintln(out, "Active receipts, records and audits stay unchanged.")
	fmt.Fprintln(out, "review", code)
	fmt.Fprintln(out, "To confirm, run kimepop-go migrate prune-receipts --approve", code)
	return false, nil
}

func (p Project) reviewSQLReceipts(ctx context.Context, tx *sql.Tx, history []string, tenant, service string, out io.Writer) error {
	target, err := p.databaseIdentity(ctx, tx)
	if err != nil {
		return errReceiptReview
	}

	now := time.Now().Unix()
	rows, err := tx.QueryContext(ctx, "SELECT token, fingerprint, expires, record_id, tag FROM kp_receipts ORDER BY token")
	if err != nil {
		return errReceiptReview
	}
	defer rows.Close()
	hash := sha256.New()
	encode := json.NewEncoder(hash)
	active, expired := 0, 0
	for rows.Next() {
		var token, request, id, result string
		var expires int64
		if rows.Scan(&token, &request, &expires, &id, &result) != nil || token == "" || request == "" || expires < 1 || id == "" || result == "" {
			return errReceiptReview
		}
		if expires > now {
			active++
			continue
		}
		expired++
		if encode.Encode([]any{token, request, expires, id, result}) != nil {
			return errReceiptReview
		}
	}
	if rows.Err() != nil || rows.Close() != nil {
		return errReceiptReview
	}
	remove, err := p.approveReceipts(active, expired, []any{target, tenant, service, history, hash.Sum(nil)}, out)
	if err != nil || !remove {
		return err
	}
	result, err := tx.ExecContext(ctx, "DELETE FROM kp_receipts WHERE expires<=$1", now)
	if err != nil {
		return errors.New("receipt cleanup unavailable")
	}
	if count, err := result.RowsAffected(); err != nil || count != int64(expired) {
		return errChangedReceipts
	}
	if err := tx.Commit(); err != nil {
		return errors.New("commit uncertain, preview receipts again before retrying")
	}
	fmt.Fprintln(out, "pruned", expired)
	return nil
}

// Bind approvals to the selected endpoint and database without including
// driver credentials, connection parameters or a project file path in output.
func (p Project) documentReceiptScope(dsn, name string) (string, error) {
	var network, host string
	switch p.Driver {
	case "mysql":
		cfg, err := mysql.ParseDSN(dsn)
		if err != nil {
			return "", errReceiptReview
		}
		network, host = cfg.Net, cfg.Addr
	case "mongodb":
		u, err := url.Parse(dsn)
		if err != nil {
			return "", errReceiptReview
		}
		network, host = u.Scheme, u.Host
	default:
		return "", errReceiptReview
	}
	if name == "" || host == "" {
		return "", errReceiptReview
	}
	layout, err := p.documentPlan()
	if err != nil {
		return "", errReceiptReview
	}
	raw, err := json.Marshal([]any{network, host, name, layout})
	if err != nil {
		return "", errReceiptReview
	}
	return digest(raw), nil
}

func (p Project) reviewDocumentReceipts(r app.Reader, log adapters.SchemaLog, out io.Writer) error {
	if p.receiptScope == "" {
		return errReceiptReview
	}
	now := time.Now().Unix()
	active, expired, set, err := adapters.DocumentReceiptReview(r, now)
	if err != nil {
		return errReceiptReview
	}
	remove, err := p.approveReceipts(active, expired, []any{p.receiptScope, log, set}, out)
	if err != nil || !remove {
		return err
	}
	_, pruned, err := adapters.DocumentReceipts(r, now, true)
	if err != nil {
		return errReceiptReview
	}
	if pruned != expired {
		return errChangedReceipts
	}
	fmt.Fprintln(out, "pruned", pruned)
	return nil
}
