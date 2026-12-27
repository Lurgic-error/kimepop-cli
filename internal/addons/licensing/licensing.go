// Package licensing issues opaque, revocable verification codes. It receives
// eligibility decisions from authorized reviewers in the owning service.
package licensing

import (
	"crypto/rand"
	"errors"
	"github.com/Lurgic-error/kimepop-cli/internal/documents"
	"slices"
	"time"
)

var ErrLicence = errors.New("invalid licence transition")

type Licence struct {
	Holder, Category, Reviewer, Issuer, Condition, State, Proof string
	Issued, Expiry                                              time.Time
}
type Register map[string]Licence

func (r *Register) Submit(id, holder, category string) error {
	if *r == nil {
		*r = Register{}
	}
	if _, ok := (*r)[id]; ok || id == "" || holder == "" || category == "" {
		return ErrLicence
	}
	(*r)[id] = Licence{Holder: holder, Category: category, State: "pending"}
	return nil
}
func (r Register) Review(id, reviewer string, eligible bool) error {
	l := r[id]
	if l.State != "pending" || l.Holder == reviewer || reviewer == "" {
		return ErrLicence
	}
	l.Reviewer = reviewer
	l.State = "denied"
	if eligible {
		l.State = "eligible"
	}
	r[id] = l
	return nil
}
func (r Register) Issue(id, issuer, condition string, start, end time.Time) error {
	l := r[id]
	if l.State != "eligible" || issuer == "" || issuer == l.Reviewer || issuer == l.Holder || condition == "" || start.IsZero() || !end.After(start) {
		return ErrLicence
	}
	l.Issued, l.Expiry, l.Issuer, l.Condition, l.State, l.Proof = start, end, issuer, condition, "active", rand.Text()
	r[id] = l
	return nil
}
func (r Register) Certificate(id string) (string, []byte, error) {
	l := r[id]
	if l.State != "active" {
		return "", nil, ErrLicence
	}
	b, err := documents.CodeImage("qr", l.Proof)
	return l.Proof, b, err
}
func (r Register) Verify(code string, at time.Time) bool {
	for _, l := range r {
		if code != "" && l.State == "active" && code == l.Proof && !at.Before(l.Issued) && at.Before(l.Expiry) {
			return true
		}
	}
	return false
}
func (r Register) Reminders(now time.Time, window time.Duration) []string {
	var ids []string
	for id, l := range r {
		if l.State == "active" && now.Before(l.Expiry) && !l.Expiry.After(now.Add(window)) {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}
func (r Register) Change(id, op, actor, value string, expiry time.Time) error {
	l := r[id]
	if actor == "" || actor == l.Holder || l.State != "active" && !(l.State == "suspended" && (op == "reinstate" || op == "revoke")) {
		return ErrLicence
	}
	switch op {
	case "suspend":
		l.State = "suspended"
	case "reinstate":
		if l.State != "suspended" {
			return ErrLicence
		}
		l.State = "active"
	case "revoke":
		l.State = "revoked"
	case "transfer":
		if value == "" || value == actor {
			return ErrLicence
		}
		l.Holder = value
	case "amend":
		if value == "" {
			return ErrLicence
		}
		l.Condition = value
	case "renew":
		if !expiry.After(l.Expiry) {
			return ErrLicence
		}
		l.Expiry = expiry
	default:
		return ErrLicence
	}
	l.Proof = rand.Text()
	r[id] = l
	return nil
}

// Document renders the active licence for an authorized document operator.
func (r Register) Document(id string, actor documents.Operator, tenant string, at time.Time) ([]byte, error) {
	l := r[id]
	if actor.Automated || !r.Verify(l.Proof, at) {
		return nil, ErrLicence
	}
	tpl := documents.Template{Name: "licence", Kind: "licence", Version: 1, Title: "Licence", Organization: tenant, Blocks: []documents.Block{
		{Text: "Holder {{holder}}"}, {Text: "Category {{category}}"}, {Text: "Conditions {{condition}}"}, {Text: "Valid until {{expiry}}"}, {Text: "Verification code {{proof}}"},
	}}
	return tpl.Render(actor, tenant, "pdf", documents.Input{Number: id, Fields: map[string]string{"holder": l.Holder, "category": l.Category, "condition": l.Condition, "expiry": l.Expiry.UTC().Format(time.DateOnly), "proof": l.Proof}})
}
