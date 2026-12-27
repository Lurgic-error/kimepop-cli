package jobs

import (
	"github.com/robfig/cron/v3"
	"regexp"
	"slices"
	"time"
	_ "time/tzdata"
)

// Use an explicit IANA zone. The first UTC instant sets the local wall time.
// An absent zone preserves the elapsed-time cron scheduler.
var scheduleZone = regexp.MustCompile(`^(UTC|[A-Za-z_]+(/[A-Za-z0-9_+-]+)+)$`)

func (s Spec) validTiming() bool {
	if s.Backoff < 0 || s.Backoff > 3600 || s.SkipAfter < 0 || s.SkipAfter > 10080 {
		return false
	}
	if s.Zone == "" {
		return len(s.Weekdays) == 0 && len(s.Holidays) == 0 && (s.SkipAfter == 0 || s.Cron != "")
	}
	if s.Cron != "" || len(s.Zone) > 64 || !scheduleZone.MatchString(s.Zone) || s.At.Second() != 0 || s.At.Nanosecond() != 0 || len(s.Weekdays) > 7 || len(s.Holidays) > 366 {
		return false
	}
	loc, err := time.LoadLocation(s.Zone)
	if err != nil {
		return false
	}
	for i, d := range s.Weekdays {
		if d < 1 || d > 7 || slices.Contains(s.Weekdays[:i], d) {
			return false
		}
	}
	for i, day := range s.Holidays {
		if _, err := time.Parse(time.DateOnly, day); err != nil || slices.Contains(s.Holidays[:i], day) {
			return false
		}
	}
	return s.allowedDate(s.At.In(loc))
}
func (s Spec) allowedDate(d time.Time) bool {
	weekday := (int(d.Weekday())+6)%7 + 1
	return (len(s.Weekdays) == 0 || slices.Contains(s.Weekdays, weekday)) && !slices.Contains(s.Holidays, d.Format(time.DateOnly))
}

func (s Spec) following(now time.Time) (time.Time, error) {
	if s.Zone == "" {
		return next(s.Cron, now)
	}
	if !s.validTiming() {
		return time.Time{}, errJob
	}
	loc, err := time.LoadLocation(s.Zone)
	if err != nil {
		return time.Time{}, errJob
	}
	wall := s.At.In(loc)
	schedule, err := cron.ParseStandard("CRON_TZ=" + s.Zone + " " + wall.Format("04 15") + " * * *")
	if err != nil {
		return time.Time{}, errJob
	}
	// Always advance to a later local date. This coalesces any missed
	// occurrences and prevents a second run during the fall-back fold.
	today := now.In(loc).Format(time.DateOnly)
	for range 3000 {
		now = schedule.Next(now)
		if now.IsZero() {
			break
		}
		d := now.In(loc)
		if d.Format(time.DateOnly) > today && s.allowedDate(d) {
			return now.UTC(), nil
		}
	}
	return time.Time{}, errJob
}
