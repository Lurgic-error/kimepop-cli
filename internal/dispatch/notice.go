// Package dispatch supplies tenant-scoped delivery state for outbox workers.
// Persist mutations in the owning repository. Enforce a unique delivery ID
// at the provider for safe retries after uncertain outcomes.
package dispatch

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"regexp"
	"slices"
	"strings"
	"time"
)

type Recipient struct {
	Tenant, ID, Language, Zone string
	Roles, Departments, Muted  []string
	QuietFrom, QuietTo         int
}
type NoticeRule struct {
	Event, Role, Department string
	Users, Channels, Safe   []string
	Mandatory               bool
	Text                    map[string]string
	Digest                  time.Duration
}
type Trigger struct {
	Tenant, ID, Name string
	Fields           map[string]string
	NotBefore        time.Time
}
type Step struct {
	At     time.Time
	Status string
}
type Notice struct {
	ID, Tenant, Recipient, Channel, Body, State, Receipt string
	Attempts                                             int
	Due, ReadAt                                          time.Time
	History                                              []Step
}
type Notices struct {
	Tenant   string
	Attempts int
	Delay    time.Duration
	Items    map[string]Notice
	Seen     map[string]bool
}
type Sender func(context.Context, Notice) (string, error)

var errDelivery = errors.New("invalid or unavailable delivery")
var marker = regexp.MustCompile(`\{\{([A-Za-z0-9_.-]+)\}\}`)

func fingerprint(parts ...any) string {
	data, _ := json.Marshal(parts)
	hash := sha256.Sum256(data)
	return hex.EncodeToString(hash[:])
}
func schedule(r Recipient, at time.Time) (time.Time, error) {
	if r.QuietFrom < 0 || r.QuietFrom >= 24 || r.QuietTo < 0 || r.QuietTo >= 24 {
		return at, errDelivery
	}
	if r.QuietFrom == r.QuietTo {
		return at, nil
	}
	loc, err := time.LoadLocation(r.Zone)
	if err != nil || r.Zone == "" || r.Zone == "Local" {
		return at, errDelivery
	}
	local := at.In(loc)
	for range 30 {
		h := local.Hour()
		if r.QuietFrom < r.QuietTo && (h < r.QuietFrom || h >= r.QuietTo) || r.QuietFrom > r.QuietTo && h >= r.QuietTo && h < r.QuietFrom {
			return local.UTC(), nil
		}
		local = local.Add(time.Hour - time.Duration(local.Minute())*time.Minute - time.Duration(local.Second())*time.Second - time.Duration(local.Nanosecond()))
	}
	return at, errDelivery
}
func (s *Notices) Plan(now time.Time, r NoticeRule, e Trigger, people []Recipient) (int, error) {
	if e.Tenant == "" || e.Tenant != s.Tenant || e.ID == "" || e.Name == "" || e.Name != r.Event || s.Delay <= 0 || s.Delay > 24*time.Hour || s.Attempts < 1 || s.Attempts > 12 || r.Digest < 0 || r.Digest > 24*time.Hour || len(r.Channels) == 0 || r.Role == "" && r.Department == "" && len(r.Users) == 0 {
		return 0, errDelivery
	}
	planned := maps.Clone(s.Items)
	if planned == nil {
		planned = map[string]Notice{}
	}
	seen := maps.Clone(s.Seen)
	if seen == nil {
		seen = map[string]bool{}
	}
	count := 0
	for _, p := range people {
		if p.ID == "" || p.Tenant != s.Tenant || len(r.Users) > 0 && !slices.Contains(r.Users, p.ID) || r.Role != "" && !slices.Contains(p.Roles, r.Role) || r.Department != "" && !slices.Contains(p.Departments, r.Department) {
			continue
		}
		text := r.Text[p.Language]
		if text == "" {
			text = r.Text["en"]
		}
		if len(text) > 4096 || text == "" {
			return 0, errDelivery
		}
		body := marker.ReplaceAllStringFunc(text, func(key string) string {
			field := key[2 : len(key)-2]
			if !slices.Contains(r.Safe, field) || len(e.Fields[field]) > 4096 {
				return "[redacted]"
			}
			return e.Fields[field]
		})
		if len(body) > 16384 || strings.TrimSpace(body) == "" {
			return 0, errDelivery
		}
		for _, ch := range r.Channels {
			switch ch {
			case "email", "sms", "app", "webhook", "push", "whatsapp":
			default:
				return 0, errDelivery
			}
			if !r.Mandatory && slices.Contains(p.Muted, ch) {
				continue
			}
			key := fingerprint(s.Tenant, e.Name, e.ID, p.ID, ch)
			if seen[key] {
				continue
			}
			due := now
			if e.NotBefore.After(due) {
				due = e.NotBefore
			}
			id := key
			if r.Digest > 0 {
				bucket := due.UTC().Truncate(r.Digest)
				due = bucket.Add(r.Digest)
				id = fingerprint(r, s.Tenant, p.ID, ch, bucket)
			}
			if !r.Mandatory {
				var err error
				due, err = schedule(p, due)
				if err != nil {
					return 0, err
				}
			}
			n, exists := planned[id]
			if exists {
				if n.State != "queued" || n.Attempts != 0 || len(n.Body)+len(body) > 65535 {
					return 0, errDelivery
				}
				n.Body += "\n" + body
			} else {
				n = Notice{ID: id, Tenant: s.Tenant, Recipient: p.ID, Channel: ch, Body: body, Due: due, State: "queued", History: []Step{{now, "queued"}}}
			}
			planned[id] = n
			seen[key] = true
			count++
		}
	}
	s.Items, s.Seen = planned, seen
	return count, nil
}
func (s Notices) Due(at time.Time) []string {
	var ids []string
	for id, n := range s.Items {
		if n.Tenant == s.Tenant && n.State == "queued" && !n.Due.After(at) {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}
func (s *Notices) Deliver(ctx context.Context, now time.Time, id string, providers []Sender) error {
	n, ok := s.Items[id]
	if !ok || n.Tenant != s.Tenant || n.State != "queued" || n.Due.After(now) || ctx.Err() != nil {
		return errDelivery
	}
	n.Attempts++
	if n.Channel == "app" {
		n.State = "delivered"
	} else {
		for _, send := range providers {
			if send == nil || ctx.Err() != nil {
				break
			}
			n.History = slices.Clone(n.History)
			receipt, err := send(ctx, n)
			if err == nil && receipt != "" {
				n.Receipt, n.State = receipt, "sent"
				break
			}
		}
		if n.State == "queued" {
			if n.Attempts >= s.Attempts {
				n.State = "failed"
			} else {
				n.Due = now.Add(s.Delay << (n.Attempts - 1))
			}
		}
	}
	n.History = append(n.History, Step{now, n.State})
	s.Items[id] = n
	if n.State == "sent" || n.State == "delivered" {
		return nil
	}
	return errDelivery
}
func (s *Notices) Receipt(tenant, id, receipt string, at time.Time) error {
	n, ok := s.Items[id]
	if !ok || n.Tenant != tenant || tenant != s.Tenant || n.State != "sent" || receipt == "" || receipt != n.Receipt || at.Before(n.History[len(n.History)-1].At) {
		return errDelivery
	}
	n.State = "delivered"
	n.History = append(n.History, Step{at, n.State})
	s.Items[id] = n
	return nil
}
func (s Notices) Inbox(tenant, user string) []Notice {
	var notices []Notice
	for _, id := range slices.Sorted(maps.Keys(s.Items)) {
		n := s.Items[id]
		if n.Tenant == s.Tenant && n.Tenant == tenant && n.Recipient == user && n.Channel == "app" && n.State == "delivered" {
			n.History = slices.Clone(n.History)
			notices = append(notices, n)
		}
	}
	return notices
}
func (s *Notices) Read(tenant, user, id string, at time.Time) error {
	n, ok := s.Items[id]
	if !ok || tenant != s.Tenant || n.Tenant != tenant || n.Recipient != user || n.Channel != "app" || n.State != "delivered" || at.Before(n.Due) {
		return errDelivery
	}
	if n.ReadAt.IsZero() {
		n.ReadAt = at
		n.History = append(n.History, Step{at, "read"})
		s.Items[id] = n
	}
	return nil
}
