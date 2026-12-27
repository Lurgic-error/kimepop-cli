// Package process contains business policies with no transport or database dependencies.
package process

import (
	"errors"
	"slices"
	"strings"
	"sync"
	"time"
	_ "time/tzdata"
)

// Shift is a half-open interval in local minutes after midnight.
type Shift struct{ Start, End int }
type Calendar struct {
	Region, Zone string
	Version      int
	Week         map[time.Weekday][]Shift
	// Dates use YYYY-MM-DD. Empty hours close the day.
	Exceptions map[string][]Shift
}

var errCalendar = errors.New("invalid calendar or time range")

func validHours(hours []Shift) bool {
	end := 0
	for _, h := range hours {
		if h.Start < end || h.End <= h.Start || h.End > 1440 {
			return false
		}
		end = h.End
	}
	return true
}
func (c Calendar) location() (*time.Location, error) {
	if c.Region == "" || strings.TrimSpace(c.Region) != c.Region || c.Version < 1 || c.Zone == "" || c.Zone == "Local" {
		return nil, errCalendar
	}
	open := false
	for day, hours := range c.Week {
		if day < time.Sunday || day > time.Saturday || !validHours(hours) {
			return nil, errCalendar
		}
		open = open || len(hours) > 0
	}
	if !open {
		return nil, errCalendar
	}
	for day, hours := range c.Exceptions {
		if _, err := time.Parse(time.DateOnly, day); err != nil || !validHours(hours) {
			return nil, errCalendar
		}
	}
	return time.LoadLocation(c.Zone)
}

func copyHours[K comparable](v map[K][]Shift) map[K][]Shift {
	out := make(map[K][]Shift, len(v))
	for k, h := range v {
		out[k] = slices.Clone(h)
	}
	return out
}
func (c Calendar) clone() Calendar {
	c.Week = copyHours(c.Week)
	c.Exceptions = copyHours(c.Exceptions)
	return c
}

// Iterate local dates on a UTC civil axis to avoid skipping an extra day at
// a zone transition. Count elapsed time between local shift boundaries.
func (c Calendar) walk(from, to time.Time, visit func(time.Time, time.Time) bool) error {
	loc, err := c.location()
	if err != nil || from.IsZero() || !to.IsZero() && to.Before(from) {
		return errCalendar
	}
	y, m, d := from.In(loc).Date()
	date := time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
	for range 3660 {
		y, m, d = date.Date()
		wall := func(minutes int) time.Time { return time.Date(y, m, d, minutes/60, minutes%60, 0, 0, loc) }
		if !to.IsZero() && !to.After(wall(0)) {
			return nil
		}
		hours, ok := c.Exceptions[date.Format(time.DateOnly)]
		if !ok {
			hours = c.Week[date.Weekday()]
		}
		for _, shift := range hours {
			start, end := wall(shift.Start), wall(shift.End)
			// Reject nonexistent local boundary times instead of normalizing them.
			if start.Hour()*60+start.Minute() != shift.Start || end.Hour()*60+end.Minute() != shift.End%1440 || !start.Before(end) {
				return errCalendar
			}
			if from.After(start) {
				start = from
			}
			if !to.IsZero() && to.Before(end) {
				end = to
			}
			if start.Before(end) && visit(start, end) {
				return nil
			}
		}
		date = date.AddDate(0, 0, 1)
	}
	return errors.New("calendar horizon exceeds 3660 days")
}

// Deadline advances by working time. Durations include seconds and fractions.
func (c Calendar) Deadline(from time.Time, remaining time.Duration) (time.Time, error) {
	if remaining < 0 || from.IsZero() {
		return time.Time{}, errCalendar
	}
	if remaining == 0 {
		_, err := c.location()
		return from, err
	}
	var due time.Time
	err := c.walk(from, time.Time{}, func(a, b time.Time) bool {
		if remaining <= b.Sub(a) {
			due = a.Add(remaining)
			return true
		}
		remaining -= b.Sub(a)
		return false
	})
	return due, err
}
func (c Calendar) WorkingTime(from, to time.Time) (time.Duration, error) {
	if to.IsZero() {
		return 0, errCalendar
	}
	var total time.Duration
	err := c.walk(from, to, func(a, b time.Time) bool { total += b.Sub(a); return false })
	return total, err
}

// WorkingDays counts local dates with positive working time in [from,to).
func (c Calendar) WorkingDays(from, to time.Time) (int, error) {
	if to.IsZero() {
		return 0, errCalendar
	}
	loc, err := c.location()
	if err != nil {
		return 0, err
	}
	days := 0
	var prev string
	err = c.walk(from, to, func(a, b time.Time) bool {
		day := a.In(loc).Format(time.DateOnly)
		if prev != day {
			days++
			prev = day
		}
		return false
	})
	return days, err
}

type publication struct {
	at       time.Time
	calendar Calendar
}

// CalendarBook indexes approved versions by region. Rebuild it from the
// owning service's publications in increasing effective-time order.
type CalendarBook struct {
	mu      sync.RWMutex
	regions map[string][]publication
}

func (b *CalendarBook) Publish(c Calendar, at time.Time) error {
	if _, err := c.location(); err != nil || at.IsZero() {
		return errCalendar
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.regions == nil {
		b.regions = make(map[string][]publication)
	}
	history := b.regions[c.Region]
	if n := len(history); n > 0 {
		last := history[n-1]
		if !at.After(last.at) || c.Version <= last.calendar.Version {
			return errCalendar
		}
	}
	b.regions[c.Region] = append(history, publication{at, c.clone()})
	return nil
}
func (b *CalendarBook) At(region string, at time.Time) (Calendar, error) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	for _, pub := range slices.Backward(b.regions[region]) {
		if !pub.at.After(at) {
			return pub.calendar.clone(), nil
		}
	}
	return Calendar{}, errCalendar
}
