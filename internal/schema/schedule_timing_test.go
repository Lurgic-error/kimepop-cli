package schema

import "testing"

func TestLocalScheduleAliases(t *testing.T) {
	s := DeadlineSchedule{First: "2026-01-01T00:00:00Z"}
	for _, zone := range []string{"Local", "EST", "GMT", "/UTC", "Africa/../UTC", "US/"} {
		s.Zone = zone
		if s.validTiming(nil) {
			t.Errorf("accepted %s", zone)
		}
	}
	for _, zone := range []string{"Africa/Dar_es_Salaam", "UTC", "Etc/GMT+1", "America/Argentina/Buenos_Aires"} {
		s.Zone = zone
		if !s.validTiming(nil) {
			t.Errorf("rejected %s", zone)
		}
	}
}

func TestDeadlineNotification(t *testing.T) {
	for _, tc := range []struct {
		team, template, escalation string
		after                      int
		ok                         bool
	}{
		{"review", "overdue", "", 0, true}, {"review", "overdue", "lead", 60, true}, {"review", "follow-up", "lead", 60, true},
		{"", "overdue", "", 0, false}, {"review", "overdue", "review", 60, false}, {"review", "overdue", "lead", 0, false},
		{"review", "raw", "", 0, false}, {"review", "overdue", "", 30, false}, {"review", "overdue", "lead", 10081, false},
	} {
		n := DeadlineNotification{Team: tc.team, Template: tc.template, Escalation: tc.escalation, After: tc.after}
		if n.Valid() != tc.ok {
			t.Error(tc)
		}
	}
}
