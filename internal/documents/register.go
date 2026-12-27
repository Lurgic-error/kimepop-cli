// Package documents supplies document policies for an owning application.
// Load a private copy per transaction and persist state, audit and disposal
// intents together using an expected revision.
package documents

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
)

type Operator struct {
	Tenant, ID string
	Grants     []string
	Automated  bool
}
type Metadata struct {
	Title, Category, Class       string
	KeepUntil, ReviewAt, Expires time.Time
}
type Version struct {
	File, Digest, Author, Reason string
	Created                      time.Time
}
type Document struct {
	Metadata
	Status, Lock, Requester string
	Hold                    bool
	Versions                []Version
	Index                   map[string]bool
	Last                    time.Time
}
type Access struct {
	Number, Actor, Operation, Reason string
	At                               time.Time
}
type Disposal struct{ Number, File, Digest string }
type Register struct {
	Tenant, Prefix string
	Counter        uint64
	Documents      map[string]Document
	Audit          []Access
	Disposals      []Disposal
}

var errDocument = errors.New("document unavailable or operation denied")
var code = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$`)
var digest = regexp.MustCompile(`^[a-f0-9]{64}$`)

func (b *Register) allows(p Operator, d Document, op string) bool {
	return p.ID != "" && p.Tenant != "" && b.Tenant == p.Tenant && slices.Contains(p.Grants, op) && (d.Class == "internal" || slices.Contains(p.Grants, d.Class))
}
func (b *Register) record(p Operator, id string, d Document, at time.Time, op, reason string) {
	d.Last = at
	b.Documents[id] = d
	b.Audit = append(b.Audit, Access{id, p.ID, op, reason, at})
}
func (b *Register) Create(p Operator, at time.Time, m Metadata) (string, error) {
	d := Document{Metadata: m, Status: "draft"}
	if !code.MatchString(b.Prefix) || !b.allows(p, d, "create") || !slices.Contains([]string{"internal", "restricted", "confidential"}, m.Class) || strings.TrimSpace(m.Title) == "" || strings.TrimSpace(m.Category) == "" || at.IsZero() || !m.KeepUntil.After(at) || !m.Expires.IsZero() && !m.Expires.After(at) || b.Counter >= 999999999 {
		return "", errDocument
	}
	if b.Documents == nil {
		b.Documents = map[string]Document{}
	}
	id := fmt.Sprintf("%s-%06d", b.Prefix, b.Counter+1)
	if _, exists := b.Documents[id]; exists {
		return "", errDocument
	}
	b.Counter++
	b.record(p, id, d, at, "create", "")
	return id, nil
}
func (d Document) expired(at time.Time) bool { return !d.Expires.IsZero() && !at.Before(d.Expires) }
func (b *Register) Act(p Operator, id string, at time.Time, op, reason string) error {
	d, ok := b.Documents[id]
	if !ok || d.Status == "disposed" || at.Before(d.Last) || strings.TrimSpace(reason) == "" || p.Automated {
		return errDocument
	}
	granted := func(g string) bool { return b.allows(p, d, g) }
	switch op {
	case "checkout":
		if !granted("edit") || d.Lock != "" || d.expired(at) || !slices.Contains([]string{"draft", "checkedIn", "approved"}, d.Status) {
			return errDocument
		}
		d.Lock = p.ID
	case "unlock":
		if !granted("edit") || d.Lock != p.ID {
			return errDocument
		}
		d.Lock = ""
	case "approve":
		if !granted("approve") || d.Status != "checkedIn" || d.Lock != "" || d.expired(at) || d.Versions[len(d.Versions)-1].Author == p.ID {
			return errDocument
		}
		d.Status = "approved"
	case "publish":
		if !granted("publish") || d.Status != "approved" || d.Lock != "" || d.expired(at) {
			return errDocument
		}
		d.Status = "published"
	case "unpublish":
		if !granted("publish") || d.Status != "published" {
			return errDocument
		}
		d.Status = "approved"
	case "hold", "releaseHold":
		if !granted("hold") || d.Hold == (op == "hold") {
			return errDocument
		}
		d.Hold = op == "hold"
		if d.Hold {
			d.Requester = ""
		}
	case "requestDisposal", "dispose":
		if !granted("dispose") || d.Hold || d.Lock != "" || at.Before(d.KeepUntil) || d.Status == "published" && !d.expired(at) {
			return errDocument
		}
		if op == "requestDisposal" {
			if d.Requester != "" {
				return errDocument
			}
			d.Requester = p.ID
		} else {
			if d.Requester == "" || d.Requester == p.ID {
				return errDocument
			}
			for _, v := range d.Versions {
				b.Disposals = append(b.Disposals, Disposal{id, v.File, v.Digest})
			}
			d = Document{Status: "disposed"}
		}
	default:
		return errDocument
	}
	if d.Requester != "" && op != "requestDisposal" && op != "hold" {
		return errDocument
	}
	b.record(p, id, d, at, op, reason)
	return nil
}

// CheckIn references a scanned, authorized immutable object by ID and digest.
func (b *Register) CheckIn(p Operator, id string, at time.Time, file, hash, reason string) error {
	d, ok := b.Documents[id]
	if !ok || !b.allows(p, d, "edit") || d.Lock != p.ID || p.Automated || at.Before(d.Last) || d.expired(at) || !code.MatchString(file) || !digest.MatchString(hash) || strings.TrimSpace(reason) == "" {
		return errDocument
	}
	d.Versions = append(d.Versions, Version{file, hash, p.ID, reason, at})
	d.Status, d.Lock, d.Index = "checkedIn", "", nil
	b.record(p, id, d, at, "checkin", reason)
	return nil
}
func (b *Register) visible(p Operator, d Document, at time.Time) bool {
	return len(d.Versions) > 0 && b.allows(p, d, "read") && !d.expired(at) && !at.Before(d.Last) && (d.Status == "published" || slices.Contains(p.Grants, "edit"))
}
func (b *Register) Read(p Operator, id string, at time.Time) (Version, error) {
	d := b.Documents[id]
	if !b.visible(p, d, at) {
		return Version{}, errDocument
	}
	b.record(p, id, d, at, "read", "")
	return d.Versions[len(d.Versions)-1], nil
}

type Difference struct {
	ContentChanged    bool
	Previous, Current string
}

func (b *Register) Compare(p Operator, id string, at time.Time, prev, next int) (Difference, error) {
	d := b.Documents[id]
	if !b.visible(p, d, at) || !b.allows(p, d, "edit") || prev <= 0 || next <= 0 || prev > len(d.Versions) || next > len(d.Versions) {
		return Difference{}, errDocument
	}
	a, c := d.Versions[prev-1], d.Versions[next-1]
	b.record(p, id, d, at, "compare", "")
	return Difference{a.Digest != c.Digest, a.File, c.File}, nil
}
func (b *Register) Reviews(p Operator, at time.Time) []string {
	var due []string
	for id, d := range b.Documents {
		if b.visible(p, d, at) && !d.ReviewAt.IsZero() && !at.Before(d.ReviewAt) {
			due = append(due, id)
		}
	}
	slices.Sort(due)
	return due
}
func (b *Register) HasEvent(id, op, user string) bool {
	return slices.ContainsFunc(b.Audit, func(a Access) bool { return a.Operation == op && a.Actor == user && a.Number == id })
}
func words(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) })
}

type Recognizer func(context.Context, string, string) (string, error)

func (b *Register) Index(ctx context.Context, p Operator, id string, at time.Time, read Recognizer) error {
	d := b.Documents[id]
	if !b.visible(p, d, at) || !b.allows(p, d, "index") || read == nil {
		return errDocument
	}
	v := d.Versions[len(d.Versions)-1]
	text, err := read(ctx, v.File, v.Digest)
	if err != nil || len(text) > 1<<20 || ctx.Err() != nil {
		return errDocument
	}
	d.Index = map[string]bool{}
	for _, word := range words(d.Title + " " + text) {
		d.Index[word] = true
	}
	b.record(p, id, d, at, "index", "")
	return nil
}
func (b *Register) Search(p Operator, at time.Time, query string) []string {
	keys := words(query)
	if len(keys) == 0 || len(keys) > 64 {
		return nil
	}
	var matches []string
	for _, id := range slices.Sorted(maps.Keys(b.Documents)) {
		d := b.Documents[id]
		if b.visible(p, d, at) && !slices.ContainsFunc(keys, func(k string) bool { return !d.Index[k] }) {
			matches = append(matches, id)
			b.record(p, id, d, at, "search", "")
		}
	}
	return matches
}
