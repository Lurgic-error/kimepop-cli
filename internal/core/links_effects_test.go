package core

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/integration"
)

func TestCompensationReservationsSurviveTransactionBoundaries(t *testing.T) {
	first, second := breakerPair(t)
	charge := first.link
	refund := charge
	refund.ID = "refund"
	refund.Compensates = charge.Reference()
	j := linkJournal{sources: []integration.Link{charge, refund}}
	const owner = "original-record"
	purchase := queuedLink{ID: "capture", Payload: Record{"reference": "private-reference"}}
	reversal := queuedLink{ID: "undo", Payload: purchase.Payload}
	verify := func(worker breakerWorker, want error, action func(Tx) error) {
		t.Helper()
		if err := worker.db.Transaction(t.Context(), action); !errors.Is(err, want) {
			t.Fatalf("journal operation: %v, expected %v", err, want)
		}
	}
	reserve := func(tx Tx) error { return j.bindEffect(tx, charge, owner, &purchase) }
	reverse := func(tx Tx) error { return j.bindEffect(tx, refund, owner, &reversal) }
	confirm := func(tx Tx) error { return settleEffect(tx, charge, purchase) }
	verify(first, ErrConflict, func(tx Tx) error { return j.bindEffect(tx, charge, "", &purchase) })
	verify(first, ErrConflict, reverse)
	verify(first, nil, reserve)
	verify(second, ErrConflict, reserve)
	verify(second, ErrConflict, reverse)
	verify(first, ErrConflict, func(tx Tx) error { wrong := purchase; wrong.ID = "other"; return settleEffect(tx, charge, wrong) })
	verify(first, nil, confirm)
	verify(second, ErrConflict, confirm)
	verify(second, ErrConflict, func(tx Tx) error { return j.bindEffect(tx, refund, "different-record", &reversal) })
	verify(second, ErrConflict, func(tx Tx) error {
		wrong := reversal
		wrong.Payload = Record{"reference": "different"}
		return j.bindEffect(tx, refund, owner, &wrong)
	})
	verify(first, nil, func(tx Tx) error {
		row, err := tx.Get(linkEffects, purchase.Effect)
		if err != nil {
			return err
		}
		b, err := json.Marshal(row)
		if strings.Contains(string(b), owner) || strings.Contains(string(b), "private-reference") {
			t.Error("journal retained original values")
		}
		return err
	})
	verify(second, nil, reverse)
	verify(first, ErrConflict, reverse)
	verify(second, nil, func(tx Tx) error { return settleEffect(tx, refund, reversal) })
	verify(first, ErrNotFound, func(tx Tx) error { return settleEffect(tx, refund, reversal) })
	verify(first, ErrConflict, reverse)
}
