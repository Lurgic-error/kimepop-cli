// Package payments provides invoice rules in minor currency units. Persist
// an aggregate with optimistic concurrency in the owning service.
package payments

import (
	"context"
	"errors"
	"math"
	"math/big"
	"regexp"
	"slices"
	"time"
)

var ErrPayment = errors.New("invalid payment")
var currency = regexp.MustCompile("^[A-Z]{3}$")

type Fee struct {
	Effective             time.Time
	Minor, TaxBasisPoints int64
}
type Request struct {
	Invoice, Reference, Currency string
	Amount                       int64
}
type Order struct {
	Request
	Rail string
	Paid bool
}
type Provider interface {
	Create(context.Context, Request) (Order, error)
	Verify(context.Context, Order) (Order, error)
}
type Adapter struct {
	Rail     string
	Exchange func(context.Context, string, Order) (Order, error)
}

func (a Adapter) Create(ctx context.Context, r Request) (Order, error) {
	if a.Exchange == nil || !slices.Contains([]string{"mobile", "bank", "government"}, a.Rail) {
		return Order{}, ErrPayment
	}
	return a.Exchange(ctx, "order", Order{Request: r, Rail: a.Rail})
}
func (a Adapter) Verify(ctx context.Context, o Order) (Order, error) {
	if o.Rail != a.Rail || a.Exchange == nil {
		return Order{}, ErrPayment
	}
	return a.Exchange(ctx, "status", o)
}

type Receipt struct {
	Reference, Operation, Actor string
	Amount                      int64
	At                          time.Time
}
type Settlement struct{ Net, Due, Excess int64 }
type Invoice struct {
	ID, Currency string
	Amount       int64
	Orders       map[string]Order
	Balances     map[string]int64
	Receipts     []Receipt
}

func Issue(id, unit string, at time.Time, schedule []Fee) (*Invoice, error) {
	var f Fee
	for _, v := range schedule {
		if !v.Effective.After(at) && v.Effective.After(f.Effective) {
			f = v
		}
	}
	if f.Minor <= 0 || f.TaxBasisPoints < 0 || f.TaxBasisPoints > 10000 || id == "" || !currency.MatchString(unit) {
		return nil, ErrPayment
	}
	amount := new(big.Int).Mul(big.NewInt(f.Minor), big.NewInt(10000+f.TaxBasisPoints))
	amount.Add(amount, big.NewInt(5000)).Quo(amount, big.NewInt(10000))
	if !amount.IsInt64() {
		return nil, ErrPayment
	}
	return &Invoice{id, unit, amount.Int64(), map[string]Order{}, map[string]int64{}, nil}, nil
}
func (b *Invoice) Request(ctx context.Context, p Provider, r Request) (Order, error) {
	if _, ok := b.Orders[r.Reference]; ok || p == nil || r.Amount <= 0 || r.Invoice != b.ID || r.Currency != b.Currency || r.Reference == "" {
		return Order{}, ErrPayment
	}
	o, err := p.Create(ctx, r)
	if err != nil || o.Request != r || o.Paid || o.Rail == "" {
		return Order{}, ErrPayment
	}
	b.Orders[r.Reference] = o
	return o, nil
}

// Apply requires verified callback authentication and a fresh provider lookup.
func (b *Invoice) Apply(ctx context.Context, p Provider, o Order, authenticated bool) (Receipt, error) {
	original, exists := b.Orders[o.Reference]
	if _, ok := b.Balances[o.Reference]; ok || p == nil || !authenticated || !exists || o.Request != original.Request || o.Rail != original.Rail || math.MaxInt64-b.Report().Net < o.Amount {
		return Receipt{}, ErrPayment
	}
	verified, err := p.Verify(ctx, original)
	original.Paid = true
	if err != nil || verified != original {
		return Receipt{}, ErrPayment
	}
	b.Orders[o.Reference] = verified
	b.Balances[o.Reference] = o.Amount
	r := Receipt{o.Reference, "payment", o.Rail, o.Amount, time.Now().UTC()}
	b.Receipts = append(b.Receipts, r)
	return r, nil
}
func (b *Invoice) Adjust(ref, op, actor string, amount int64) error {
	if actor == "" || amount <= 0 || amount > b.Balances[ref] || op != "refund" && (op != "reversal" || amount != b.Balances[ref]) {
		return ErrPayment
	}
	b.Balances[ref] -= amount
	b.Receipts = append(b.Receipts, Receipt{ref, op, actor, -amount, time.Now().UTC()})
	return nil
}
func (b *Invoice) History() []Receipt { return slices.Clone(b.Receipts) }
func (b *Invoice) Reconcile(actual map[string]int64) bool {
	if len(actual) != len(b.Balances) {
		return false
	}
	for k, v := range b.Balances {
		if n, ok := actual[k]; !ok || n != v {
			return false
		}
	}
	return true
}
func (b *Invoice) Report() Settlement {
	var total int64
	for _, v := range b.Balances {
		total += v
	}
	return Settlement{total, max(0, b.Amount-total), max(0, total-b.Amount)}
}
func (b *Invoice) Outstanding() int64 { return b.Report().Due }
