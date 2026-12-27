package adapters

import (
	"slices"
	"strings"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

// DocumentReceiptReview returns only counts and a stable identity for the
// expired set. Its callers must compare and prune in one writer transaction.
func DocumentReceiptReview(r app.Reader, now int64) (active, expired int, selection string, err error) {
	tx, err := numberReader(r)
	if err != nil || now < 0 {
		return 0, 0, "", errUnsupported
	}
	bucket := receiptBucket(tx.scope)
	docs, err := tx.scan(bucket, "")
	if err != nil {
		return 0, 0, "", err
	}
	slices.SortFunc(docs, func(a, b document) int { return strings.Compare(a.ID, b.ID) })
	selection = key("expired-request-receipts-v1", bucket)
	for _, doc := range docs {
		row, err := readReceipt(doc)
		if err != nil || row.ID == "" {
			return 0, 0, "", errUnsupported
		}
		if row.Expires > now {
			active++
			continue
		}
		expired++
		selection = key(selection, doc.ID, doc.Payload)
	}
	return active, expired, selection, nil
}
