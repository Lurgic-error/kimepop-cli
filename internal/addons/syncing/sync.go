// Package syncing is an in-process reference change feed. Authenticate
// devices before calling it. Attachment IDs always require fresh read grants.
package syncing

import (
	"errors"
	"slices"
	"sync"
	"time"
)

var ErrConflict = errors.New("offline revision conflict")
var errDenied = errors.New("device operation denied")

type Policy uint8

const (
	Reject Policy = iota
	KeepServer
)

type Device struct{ Tenant, User, ID string }
type Change struct {
	Submission, Collection, ID string
	Base                       int
	Deleted                    bool
	Body                       []byte
	Attachments                []string
}
type Permit func(Device, string, string, bool) bool
type Entry struct {
	Device Device
	Action string
	At     time.Time
}
type item struct {
	device Device
	change Change
}
type Feed struct {
	mu      sync.Mutex
	devices map[Device]bool
	log     []item
	history []Entry
}

func (f *Feed) record(d Device, action string) {
	f.history = append(f.history, Entry{d, action, time.Now().UTC()})
}
func (f *Feed) History() []Entry { f.mu.Lock(); defer f.mu.Unlock(); return slices.Clone(f.history) }
func (f *Feed) Register(d Device) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.devices == nil {
		f.devices = map[Device]bool{}
	}
	if _, ok := f.devices[d]; ok || d.Tenant == "" || d.User == "" || d.ID == "" {
		return errDenied
	}
	f.devices[d] = true
	f.record(d, "register")
	return nil
}
func (f *Feed) Revoke(d Device) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.devices[d] {
		return errDenied
	}
	f.devices[d] = false
	f.record(d, "revoke")
	return nil
}
func (c Change) clone() Change {
	c.Body = slices.Clone(c.Body)
	c.Attachments = slices.Clone(c.Attachments)
	return c
}
func (f *Feed) Push(d Device, c Change, p Policy, allow Permit) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.devices[d] || allow == nil || c.ID == "" || c.Collection == "" || c.Submission == "" || c.Base < 0 || p > KeepServer || len(c.Body) > 1<<20 || len(c.Attachments) > 100 || c.Deleted && (len(c.Body) > 0 || len(c.Attachments) > 0) || !allow(d, c.Collection, c.ID, true) {
		return errDenied
	}
	for _, id := range c.Attachments {
		if id == "" || !allow(d, "attachments", id, true) {
			return errDenied
		}
	}
	version := 0
	for _, e := range f.log {
		a := e.change
		if e.device == d && a.Submission == c.Submission {
			if c.Base == a.Base && c.Collection == a.Collection && c.ID == a.ID && a.Deleted == c.Deleted && slices.Equal(c.Body, a.Body) && slices.Equal(c.Attachments, a.Attachments) {
				return nil
			}
			return ErrConflict
		}
		if e.device.Tenant == d.Tenant && a.Collection == c.Collection && a.ID == c.ID {
			version++
		}
	}
	if c.Base != version {
		f.record(d, "conflict")
		if p == KeepServer {
			return nil
		}
		return ErrConflict
	}
	f.log = append(f.log, item{d, c.clone()})
	f.record(d, "push")
	return nil
}
func (f *Feed) Pull(d Device, collection string, cursor, limit int, allow Permit) ([]Change, int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.devices[d] || allow == nil || cursor < 0 || limit <= 0 || limit > 100 || collection == "" {
		return nil, 0, errDenied
	}
	var page []Change
	offset := 0
	for _, e := range f.log {
		c := e.change
		if e.device.Tenant != d.Tenant || c.Collection != collection {
			continue
		}
		offset++
		if offset <= cursor || !allow(d, collection, c.ID, false) {
			continue
		}
		c = c.clone()
		c.Attachments = slices.DeleteFunc(c.Attachments, func(id string) bool { return !allow(d, "attachments", id, false) })
		page = append(page, c)
		if len(page) == limit {
			break
		}
	}
	if cursor > offset {
		return nil, 0, errDenied
	}
	f.record(d, "pull")
	return page, offset, nil
}
