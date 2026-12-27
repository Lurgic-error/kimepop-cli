package core

import (
	"errors"
	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"net/http"
	"strconv"
)

// Per-source record counters belong to the local database, in the same
// transaction as the sender's outbox or the receiver's receipt. Delivery
// settings (e.g. retry limits) never reset the position of a contract.
const linkPositions = "_kp_link_positions"

func streamKey(l integration.Link, record string) string {
	return linkDigest(l.Source, l.ID, strconv.Itoa(l.Version), record)
}
func position(tx Tx, key string) (int, error) {
	row, err := tx.Get(linkPositions, key)
	if errors.Is(err, ErrNotFound) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	v, ok := row["sequence"].(string)
	n, e := strconv.Atoi(v)
	if !ok || e != nil || n < 1 || n >= 2147483647 {
		return 0, ErrConflict
	}
	return n, nil
}
func savePosition(tx Tx, key string, n int) error {
	return tx.Save(linkPositions, key, n, Record{"sequence": strconv.Itoa(n)})
}
func (j *linkJournal) readOrder(r *http.Request, l integration.Link) error {
	stream := r.Header.Get("X-Kimepop-Stream")
	order := r.Header.Get("X-Kimepop-Sequence")
	if !l.Ordered {
		if stream != "" || order != "" {
			return forbidden
		}
		return nil
	}
	n, err := strconv.Atoi(order)
	if !integration.ValidDeliveryID(stream) || err != nil || n < 1 || n > 2147483647 || strconv.Itoa(n) != order {
		return bad("Invalid event sequence")
	}
	j.stream, j.sequence = stream, n
	return nil
}
func (j *linkJournal) checkOrder(tx Tx) error {
	if !j.receive.Ordered {
		return nil
	}
	key := streamKey(j.receive, j.stream)
	n, err := position(tx, key)
	if err != nil {
		return err
	}
	if j.sequence <= n {
		return ErrConflict
	}
	if j.sequence != n+1 {
		return application.Problem{Code: "RATE_LIMITED", Message: "Waiting for an earlier event"}
	}
	return savePosition(tx, key, j.sequence)
}
