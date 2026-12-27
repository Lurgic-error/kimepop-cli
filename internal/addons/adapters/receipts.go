package adapters

import (
	"encoding/json"
	"math"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

// Only a managed, serialized MySQL or MongoDB write transaction exposes
// this port. Number allocation and receipts share the same lock ordering.
var _ app.Receipts = numberTransaction{}

type requestReceipt struct {
	Fingerprint string `json:"request"`
	Expires     int64  `json:"expires"`
	ID          string `json:"id,omitempty"`
	Tag         string `json:"result,omitempty"`
}

func receiptBucket(scope string) string { return key("request-receipts", scope) }

// DocumentReceipts reports only counts for this service. Cleanup needs the
// same serialized write transaction as Claim. Active or incomplete receipts
// can never be removed by an inspection or a cleanup operation.
func DocumentReceipts(r app.Reader, now int64, prune bool) (active, expired int, err error) {
	if _, write := r.(numberTransaction); prune && !write || now < 0 {
		return 0, 0, errUnsupported
	}
	tx, err := numberReader(r)
	if err != nil {
		return 0, 0, err
	}
	bucket := receiptBucket(tx.scope)
	docs, err := tx.scan(bucket, "")
	if err != nil {
		return 0, 0, err
	}
	for _, doc := range docs {
		row, err := readReceipt(doc)
		if err != nil || row.ID == "" {
			return 0, 0, errUnsupported
		}
		if row.Expires > now {
			active++
			continue
		}
		expired++
		if prune {
			if err := tx.change(bucket, doc, doc.Revision, true); err != nil {
				return 0, 0, err
			}
		}
	}
	return active, expired, nil
}

// The application passes strong tags of the scoped token, request and
// public response. Never store a request body, credentials or a raw key.
func receiptDigest(value string) bool {
	return len(value) == 66 && value[0] == '"' && value[65] == '"' && schemaDigest(value[1:65])
}

func readReceipt(doc document) (requestReceipt, error) {
	var row requestReceipt
	if !schemaDigest(doc.ID) || doc.Revision < 1 || json.Unmarshal([]byte(doc.Payload), &row) != nil ||
		row.Expires <= 0 || !receiptDigest(row.Fingerprint) ||
		(row.ID == "") != (row.Tag == "") || row.ID != "" && (!receiptDigest(row.Tag) || strings.TrimSpace(row.ID) == "") {
		return requestReceipt{}, errUnsupported
	}
	return row, nil
}

func writeReceipt(tx transaction, id string, version int, row requestReceipt) error {
	if version < 0 || version >= math.MaxInt32 {
		return app.ErrConflict
	}
	data, err := json.Marshal(row)
	if err != nil {
		return err
	}
	return tx.change(receiptBucket(tx.scope), document{id, version + 1, string(data)}, version, false)
}

func (t numberTransaction) Claim(token, fingerprint string, now, expiry int64) (app.Receipt, bool, error) {
	var empty app.Receipt
	if !receiptDigest(token) || !receiptDigest(fingerprint) || now < 0 || expiry <= now || expiry-now > 2592000 {
		return empty, false, errUnsupported
	}
	tx, err := numberReader(t)
	if err != nil {
		return empty, false, err
	}
	id := key(token)
	docs, err := tx.scan(receiptBucket(tx.scope), id)
	if err != nil {
		return empty, false, err
	}
	var version int
	if len(docs) > 0 {
		if len(docs) != 1 || docs[0].ID != id {
			return empty, false, errUnsupported
		}
		prior, err := readReceipt(docs[0])
		if err != nil {
			return empty, false, err
		}
		if prior.ID == "" {
			return empty, false, app.ErrConflict
		}
		if prior.Expires > now {
			return app.Receipt{Fingerprint: prior.Fingerprint, ID: prior.ID, Tag: prior.Tag}, false, nil
		}
		version = docs[0].Revision
	}
	err = writeReceipt(tx, id, version, requestReceipt{Fingerprint: fingerprint, Expires: expiry})
	return empty, err == nil, err
}

func (t numberTransaction) Complete(token string, result app.Receipt) error {
	if !receiptDigest(token) || !receiptDigest(result.Fingerprint) || !receiptDigest(result.Tag) ||
		!validNumberKey(result.ID) || strings.TrimSpace(result.ID) == "" {
		return errUnsupported
	}
	tx, err := numberReader(t)
	if err != nil {
		return err
	}
	id := key(token)
	docs, err := tx.scan(receiptBucket(tx.scope), id)
	if err != nil {
		return err
	}
	if len(docs) != 1 || docs[0].ID != id {
		return app.ErrConflict
	}
	row, err := readReceipt(docs[0])
	if err != nil {
		return err
	}
	if row.ID != "" || row.Fingerprint != result.Fingerprint {
		return app.ErrConflict
	}
	row.ID, row.Tag = result.ID, result.Tag
	return writeReceipt(tx, id, docs[0].Revision, row)
}
