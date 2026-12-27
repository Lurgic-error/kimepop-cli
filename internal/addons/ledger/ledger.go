// Package ledger implements single-owner journal posting and budget checks.
// Persist the book and approvals atomically inside a service transaction.
package ledger

import (
	"errors"
	"maps"
	"math"
	"math/big"
	"regexp"
	"slices"
	"time"
)

var ErrEntry = errors.New("invalid journal or period")
var currency = regexp.MustCompile("^[A-Z]{3}$")

type Period struct {
	Year, ID   string
	Start, End time.Time
}
type Budget struct{ Allocated, Reserved, Spent int64 }
type Line struct {
	Account string
	Minor   int64
}
type Journal struct {
	ID, Centre, Currency, Maker string
	At                          time.Time
	Lines                       []Line
}
type Entry struct {
	Journal
	Approver, Reverses string
}
type Rate struct {
	From, To               string
	At                     time.Time
	Numerator, Denominator int64
}
type Book struct {
	Periods  []Period
	Accounts []string
	Closed   map[string]bool
	Entries  []Entry
	Budgets  map[string]Budget
	Rates    []Rate
}

func (b *Book) Open(p Period, accounts []string) error {
	if p.ID == "" || p.Year == "" || !p.Start.Before(p.End) || len(accounts) < 2 || slices.Contains(accounts, "") {
		return ErrEntry
	}
	for _, v := range b.Periods {
		if v.ID == p.ID || v.Start.Before(p.End) && p.Start.Before(v.End) {
			return ErrEntry
		}
	}
	if len(b.Periods) == 0 {
		b.Accounts = slices.Clone(accounts)
		b.Closed = map[string]bool{}
		b.Budgets = map[string]Budget{}
	} else if !slices.Equal(accounts, b.Accounts) {
		return ErrEntry
	}
	b.Periods = append(b.Periods, p)
	return nil
}
func (b *Book) Close(id string) error {
	if b.Closed[id] || !slices.ContainsFunc(b.Periods, func(p Period) bool { return p.ID == id }) {
		return ErrEntry
	}
	b.Closed[id] = true
	return nil
}
func (b *Book) Budget(centre, unit string) Budget { return b.Budgets[centre+"/"+unit] }
func (b *Book) Allocate(centre, unit string, amount int64) error {
	if b.Budgets == nil || centre == "" || !currency.MatchString(unit) || amount <= 0 || b.Budget(centre, unit).Allocated != 0 {
		return ErrEntry
	}
	b.Budgets[centre+"/"+unit] = Budget{Allocated: amount}
	return nil
}
func (b *Book) Commit(centre, unit string, amount int64) error {
	v := b.Budget(centre, unit)
	if amount <= 0 || amount > v.Allocated-v.Spent-v.Reserved {
		return ErrEntry
	}
	v.Reserved += amount
	b.Budgets[centre+"/"+unit] = v
	return nil
}
func (b *Book) Post(j Journal, approver string) error { return b.post(j, approver, "") }
func (b *Book) post(j Journal, approver, original string) error {
	if j.ID == "" || j.Maker == "" || approver == "" || approver == j.Maker || len(j.Lines) < 2 || !currency.MatchString(j.Currency) || !slices.ContainsFunc(b.Periods, func(p Period) bool { return !b.Closed[p.ID] && !j.At.Before(p.Start) && j.At.Before(p.End) }) {
		return ErrEntry
	}
	for _, e := range b.Entries {
		if e.ID == j.ID || original != "" && e.Reverses == original {
			return ErrEntry
		}
	}
	totals := b.Report(j.Currency)
	seen := map[string]bool{}
	var debit, credit int64
	for _, l := range j.Lines {
		if !slices.Contains(b.Accounts, l.Account) || l.Minor == 0 || seen[l.Account] {
			return ErrEntry
		}
		seen[l.Account] = true
		if l.Minor > 0 {
			if l.Minor > math.MaxInt64-debit || totals[l.Account] > math.MaxInt64-l.Minor {
				return ErrEntry
			}
			debit += l.Minor
		} else {
			if l.Minor < credit-math.MaxInt64 || totals[l.Account] < math.MinInt64-l.Minor {
				return ErrEntry
			}
			credit -= l.Minor
		}
	}
	if debit != credit {
		return ErrEntry
	}
	v := b.Budget(j.Centre, j.Currency)
	if original == "" {
		if debit > v.Reserved {
			return ErrEntry
		}
		v.Reserved -= debit
		v.Spent += debit
	} else {
		if debit > v.Spent {
			return ErrEntry
		}
		v.Spent -= debit
	}
	b.Budgets[j.Centre+"/"+j.Currency] = v
	j.Lines = slices.Clone(j.Lines)
	b.Entries = append(b.Entries, Entry{j, approver, original})
	return nil
}
func (b *Book) Reverse(id, newID, maker, approver string, at time.Time) error {
	for _, e := range b.Entries {
		if e.ID != id || e.Reverses != "" || at.Before(e.At) {
			continue
		}
		j := e.Journal
		j.ID = newID
		j.Maker = maker
		j.At = at
		j.Lines = slices.Clone(j.Lines)
		for i := range j.Lines {
			j.Lines[i].Minor = -j.Lines[i].Minor
		}
		return b.post(j, approver, id)
	}
	return ErrEntry
}
func (b *Book) Report(unit string) map[string]int64 {
	report := map[string]int64{}
	for _, e := range b.Entries {
		if e.Currency == unit {
			for _, l := range e.Lines {
				report[l.Account] += l.Minor
			}
		}
	}
	return report
}
func (b *Book) Reconcile(unit string, trial map[string]int64) bool {
	return maps.Equal(b.Report(unit), trial)
}
func (b *Book) Rate(from, to string, at time.Time, n, d int64) error {
	if from == to || !currency.MatchString(from) || !currency.MatchString(to) || n <= 0 || d <= 0 || at.IsZero() {
		return ErrEntry
	}
	for _, r := range b.Rates {
		if r.From == from && r.To == to && r.At.Equal(at) {
			return ErrEntry
		}
	}
	b.Rates = append(b.Rates, Rate{from, to, at, n, d})
	return nil
}
func (b *Book) Convert(amount int64, from, to string, at time.Time) (int64, error) {
	var current Rate
	for _, v := range b.Rates {
		if v.From == from && v.To == to && !v.At.After(at) && v.At.After(current.At) {
			current = v
		}
	}
	if current.Denominator == 0 {
		return 0, ErrEntry
	}
	n := new(big.Int).Mul(big.NewInt(amount), big.NewInt(current.Numerator))
	var rem big.Int
	n.QuoRem(n, big.NewInt(current.Denominator), &rem)
	if !n.IsInt64() || rem.Sign() != 0 {
		return 0, ErrEntry
	}
	return n.Int64(), nil
}
