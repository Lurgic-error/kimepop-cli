package schema

import (
	"errors"
	"math/big"
	"regexp"
	"slices"
	"time"
)

// A band applies to the full amount starting at its inclusive lower bound.
// Origin records provenance only. An external reference is an operator's
// attribution, never proof of approval or authorization.
type TierRate struct {
	Origin    string `json:"origin,omitempty"`
	Authority string `json:"authority,omitempty"`
	Reference string `json:"reference,omitempty"`
	// Tolerance compares the declared charge to the final rounded result, inclusively.
	Tolerance *string    `json:"tolerance,omitempty"`
	Currency  string     `json:"currency"`
	Unit      string     `json:"unit"`
	Effective string     `json:"effective"`
	Bands     []RateBand `json:"bands"`
}
type RateBand struct {
	From string `json:"from"`
	BPS  *int   `json:"bps"`
}

var rateThreshold = regexp.MustCompile(`^(0|[1-9][0-9]{0,17})(\.[0-9]{1,8})?$`)

var rateCitation = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} ._()/\-]{0,95}$`)

func (r *TierRate) Valid() bool {
	if r == nil || !slices.Contains([]string{"USD", "EUR", "GBP", "KES", "TZS", "UGX"}, r.Currency) || !slices.Contains([]string{"item", "hour", "kg", "request", "worker"}, r.Unit) || !workDay(r.Effective) || len(r.Bands) < 1 || len(r.Bands) > 24 {
		return false
	}
	switch r.Origin {
	case "external":
		if !rateCitation.MatchString(r.Authority) || !rateCitation.MatchString(r.Reference) {
			return false
		}
	case "", "fictional":
		if r.Authority != "" || r.Reference != "" {
			return false
		}
	default:
		return false
	}
	if r.Tolerance != nil && !rateThreshold.MatchString(*r.Tolerance) {
		return false
	}
	var last *big.Rat
	for _, band := range r.Bands {
		if band.BPS == nil || *band.BPS < 0 || *band.BPS > 10000 || !rateThreshold.MatchString(band.From) {
			return false
		}
		bound, err := operand(band.From)
		if err != nil || last == nil && bound.Sign() != 0 || last != nil && bound.Cmp(last) <= 0 {
			return false
		}
		last = bound
	}
	return true
}

func (c *Formula) reconciles() bool {
	return c.Rate != nil && c.Rate.Tolerance != nil
}

func (f Field) charge(row map[string]any) (string, error) {
	c := f.Computed
	rate := c.Rate
	denied := errors.New("check the effective date, currency, unit and nonnegative amount")
	arity := 3
	if c.reconciles() {
		arity++
	}
	if !rate.Valid() || len(c.Args) != arity || row[c.Args[1]] != rate.Currency || row[c.Args[2]] != rate.Unit {
		return "", denied
	}
	stamp, _ := row["createdAt"].(string)
	at, err := time.Parse(time.RFC3339Nano, stamp)
	if err != nil || at.UTC().Format(time.DateOnly) < rate.Effective {
		return "", denied
	}
	amount, err := operand(row[c.Args[0]])
	if err != nil || amount.Sign() < 0 {
		return "", denied
	}
	var points int
	for _, band := range rate.Bands {
		threshold, _ := operand(band.From)
		if threshold.Cmp(amount) > 0 {
			break
		}
		points = *band.BPS
	}
	result, err := f.formatResult(amount.Mul(amount, big.NewRat(int64(points), 10000)))
	if err != nil {
		return "", err
	}
	if c.reconciles() {
		declared, err := operand(row[c.Args[3]])
		if err != nil || declared.Sign() < 0 {
			return "", errors.New("provide a nonnegative declared charge")
		}
		rounded, err := operand(result)
		if err != nil {
			return "", err
		}
		limit, err := operand(*rate.Tolerance)
		if err != nil {
			return "", err
		}
		difference := new(big.Rat).Sub(declared, rounded)
		if difference.Abs(difference).Cmp(limit) > 0 {
			return "", errors.New("the declared charge exceeds the allowed difference from the rounded charge")
		}
	}
	return result, nil
}

func RequireReconciliation(m Module) Module { return RequireRates(m) }

func RequireRates(m Module) Module {
	if _, err := m.DerivedOrder(); err != nil {
		panic(err)
	}
	return m
}

func RequireRateOrigin(m Module) Module { return RequireRates(m) }
