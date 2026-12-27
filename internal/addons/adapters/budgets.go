package adapters

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"sync"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

// A private service bucket with opaque keys. Prune expired entries on
// access to that shard so a single attempt never scans all client keys.
type budget struct {
	Until int64
	Used  int
}
type loginCharge struct {
	id      string
	expires int64
}

var errBudgetExhausted = errors.New("request limit reached")

func changeBudget(tx transaction, id string, now time.Time, window time.Duration, limit int, refund int64) (budget, error) {
	bucket := key("budget", tx.scope, id[:2])
	docs, err := tx.scan(bucket, "")
	if err != nil {
		return budget{}, err
	}
	var current budget
	revision := 0
	for _, doc := range docs {
		var b budget
		if json.Unmarshal([]byte(doc.Payload), &b) != nil || b.Used < 0 || b.Until <= 0 {
			return budget{}, errUnsupported
		}
		if b.Until <= now.UnixMilli() && refund == 0 {
			if err := tx.change(bucket, document{ID: doc.ID}, doc.Revision, true); err != nil {
				return budget{}, err
			}
			continue
		}
		if doc.ID == id {
			current = b
			revision = doc.Revision
		}
	}
	if refund != 0 {
		if current.Until != refund || current.Used == 0 {
			return current, nil
		}
		current.Used--
	} else {
		if revision == 0 {
			current.Until = now.Add(window).UnixMilli()
		}
		if current.Used <= limit {
			current.Used++
		}
	}
	raw, err := json.Marshal(current)
	if err != nil {
		return budget{}, err
	}
	return current, tx.change(bucket, document{id, revision + 1, string(raw)}, revision, false)
}

// Login attempts charge the network even when its per-account limit is
// reached. The one-shot success refund only applies to the original window.
func reserveLogin(ctx context.Context, db app.Repository, network, pair string, now time.Time) (func(), error) {
	var charges [2]loginCharge
	allowed := false
	err := db.Transaction(ctx, func(unit app.Tx) error {
		allowed = false
		tx, err := numberReader(unit)
		if err != nil {
			return err
		}
		for i, limit := range []int{100, 10} {
			id := key("login", []string{"network", "account"}[i], []string{network, pair}[i])
			b, err := changeBudget(tx, id, now, 15*time.Minute, limit, 0)
			if err != nil {
				return err
			}
			if b.Used > limit {
				return nil
			}
			charges[i] = loginCharge{id, b.Until}
		}
		allowed = true
		return nil
	})
	if err != nil || !allowed {
		return nil, err
	}
	return sync.OnceFunc(func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer cancel()
		// A failed refund keeps a stricter limit and never replays a sign-in.
		_ = db.Transaction(ctx, func(unit app.Tx) error {
			tx, err := numberReader(unit)
			if err != nil {
				return err
			}
			for _, charge := range charges {
				if _, err = changeBudget(tx, charge.id, now, 0, 0, charge.expires); err != nil {
					return err
				}
			}
			return nil
		})
	}), nil
}

func reserveRequests(ctx context.Context, db app.Repository, limits map[string]int, now time.Time, window time.Duration) (bool, error) {
	err := db.Transaction(ctx, func(unit app.Tx) error {
		tx, err := numberReader(unit)
		if err != nil {
			return err
		}
		for _, id := range slices.Sorted(maps.Keys(limits)) {
			b, err := changeBudget(tx, key("request", id), now, window, limits[id], 0)
			if err != nil {
				return err
			}
			if b.Used > limits[id] {
				return errBudgetExhausted
			}
		}
		return nil
	})
	if errors.Is(err, errBudgetExhausted) {
		return false, nil
	}
	return err == nil, err
}

func (s ManagedSQL) ReserveLogin(ctx context.Context, network, pair string, now time.Time) (func(), error) {
	return reserveLogin(ctx, s, network, pair, now)
}
func (s ManagedSQL) ReserveRequests(ctx context.Context, limits map[string]int, now time.Time, window time.Duration) (bool, error) {
	return reserveRequests(ctx, s, limits, now, window)
}
