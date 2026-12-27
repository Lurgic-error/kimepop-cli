package schema

import (
	"encoding/json"
	"testing"
)

func TestNotifyOneTransition(t *testing.T) {
	m := Module{}
	m.WorkflowPolicy = &WorkflowPolicy{Version: 1, Guards: []WorkflowGuard{
		{From: "draft", To: "approved", WithinMinutes: 5},
		{From: "draft", To: "other"},
	}}
	s := &DeadlineSchedule{Version: 1, First: "2026-01-01T00:00:00Z", Attempts: 1}
	m.Schedule = s
	for _, tc := range []struct {
		target string
		ok     bool
	}{
		{"", true},
		{`,"from":"draft","to":"approved"`, true},
		{`,"from":"draft","to":"other"`, false},
		{`,"from":"draft","to":"unknown"`, false},
		{`,"from":"draft"`, false},
		{`,"to":"approved"`, false},
		{`,"from":null,"to":null`, false},
		{`,"from":"","to":""`, false},
		{`,"destination":"all"`, false},
		{`,"teAm":"other"`, false},
	} {
		var n DeadlineNotification
		raw := []byte(`{"team":"intake","template":"overdue"` + tc.target + "}")
		err := json.Unmarshal(raw, &n)
		s.Notification = &n
		if got := err == nil && m.ValidateWork() == nil; got != tc.ok {
			t.Errorf("notice %s accepted=%t", tc.target, got)
		}
	}
}
