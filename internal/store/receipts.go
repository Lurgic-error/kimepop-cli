package store

import app "github.com/Lurgic-error/kimepop-cli/internal/application"

// The claim and its completion live inside the same serializable transaction
// as the mutation. No payload or bearer credential is stored in a receipt.
func (t transaction) Claim(key, fingerprint string, now, expiry int64) (app.Receipt, bool, error) {
	var row app.Receipt
	result, err := t.ExecContext(t.ctx, `INSERT INTO kp_receipts(token,fingerprint,expires,record_id,tag) VALUES($1,$2,$3,'','')
 ON CONFLICT(token) DO UPDATE SET fingerprint=excluded.fingerprint,expires=excluded.expires,record_id='',tag='' WHERE kp_receipts.expires<=$4`, key, fingerprint, expiry, now)
	if err != nil {
		return row, false, err
	}
	n, err := result.RowsAffected()
	if err != nil || n == 1 {
		return row, true, err
	}
	err = t.QueryRowContext(t.ctx, "SELECT fingerprint,record_id,tag FROM kp_receipts WHERE token=$1", key).Scan(&row.Fingerprint, &row.ID, &row.Tag)
	return row, false, err
}
func (t transaction) Complete(key string, row app.Receipt) error {
	return changed(t.ExecContext(t.ctx, "UPDATE kp_receipts SET record_id=$1,tag=$2 WHERE token=$3 AND fingerprint=$4 AND record_id=''", row.ID, row.Tag, key, row.Fingerprint))
}
