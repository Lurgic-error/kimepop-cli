package schema

import (
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"time"
	_ "time/tzdata"
)

var scheduleZone = regexp.MustCompile(`^(UTC|[A-Za-z_]+(/[A-Za-z0-9_+-]+)+)$`)

func (s DeadlineSchedule) validTiming(cal *WorkflowCalendar) bool {
	if s.Backoff < 0 || s.Backoff > 3600 || s.SkipAfter < 0 || s.SkipAfter > 10080 {
		return false
	}
	if s.Zone == "" {
		return s.SkipAfter == 0 || s.Minutes > 0
	}
	if len(s.Zone) > 64 || !scheduleZone.MatchString(s.Zone) || s.Minutes != 0 {
		return false
	}
	zone, err := time.LoadLocation(s.Zone)
	if err != nil {
		return false
	}
	at, err := time.Parse(time.RFC3339Nano, s.First)
	if err != nil || at.Second() != 0 || at.Nanosecond() != 0 {
		return false
	}
	day := at.In(zone)
	return cal == nil || slices.Contains(cal.Weekdays, (int(day.Weekday())+6)%7+1) && !slices.Contains(cal.Holidays, day.Format(time.DateOnly))
}
func RequireScheduleTiming(m Module) Module {
	if m.Schedule == nil || m.ValidateWork() != nil {
		panic("invalid scheduled deadline timing")
	}
	return m
}

type DeadlineNotification struct {
	Team       string `json:"team"`
	Template   string `json:"template"`
	From       string `json:"from,omitempty"`
	To         string `json:"to,omitempty"`
	Escalation string `json:"escalation,omitempty"`
	After      int    `json:"after,omitempty"`
}

var deadlineTeam = regexp.MustCompile("^[a-z][a-z0-9-]{0,39}$")

func (n DeadlineNotification) Valid() bool {
	return deadlineTeam.MatchString(n.Team) && (n.Template == "overdue" || n.Template == "follow-up") &&
		(n.From == "" && n.To == "" || n.From != "" && n.To != "" && n.From != n.To) &&
		(n.Escalation == "" && n.After == 0 || deadlineTeam.MatchString(n.Escalation) && n.Team != n.Escalation && n.After >= 1 && n.After <= 10080)
}

// Never turn a misspelled or blank transition into module-wide delivery.
func (n *DeadlineNotification) UnmarshalJSON(raw []byte) error {
	invalid := errors.New("invalid deadline notification")
	var fields map[string]json.RawMessage
	if CheckJSON(raw) != nil || json.Unmarshal(raw, &fields) != nil {
		return invalid
	}
	for key, value := range fields {
		switch key {
		case "team", "template", "from", "to", "escalation", "after":
			if string(value) == "null" || string(value) == `""` || string(value) == "0" {
				return invalid
			}
		default:
			return invalid
		}
	}
	type notice DeadlineNotification
	var parsed notice
	if json.Unmarshal(raw, &parsed) != nil || !DeadlineNotification(parsed).Valid() {
		return invalid
	}
	*n = DeadlineNotification(parsed)
	return nil
}

// MatchesGuard scopes delivery only. Counts still cover the entire module.
func (n DeadlineNotification) MatchesGuard(g WorkflowGuard) bool {
	return g.WithinMinutes > 0 && (n.From == "" && n.To == "" || n.From == g.From && n.To == g.To)
}

func RequireDeadlineNotification(m Module) Module {
	if m.Schedule == nil || m.Schedule.Notification == nil || !m.Schedule.Notification.Valid() {
		panic("invalid deadline notification")
	}
	return RequireScheduleTiming(m)
}
