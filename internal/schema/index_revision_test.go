package schema

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestIndexRevisionPreservesAuthoredOrder(t *testing.T) {
	var index Index
	if err := json.Unmarshal([]byte(`{"fields":{"warehouseId":1,"code":-1},"options":{"unique":true}}`), &index); err != nil {
		t.Fatal(err)
	}
	columns := index.Columns()
	columns[0] = "unrelated"
	module := Module{Spec: Spec{Display: []string{"warehouseId"}, Indexes: []Index{index}}}
	if module.NeedsLookupIndex() {
		t.Fatal("first column supports lookup")
	}
	module.Display[0] = "code"
	if !module.NeedsLookupIndex() {
		t.Fatal("non-leading column cannot serve as a prefix")
	}
	// A change to the set of names can leave the column count unchanged.
	delete(index.Fields, "warehouseId")
	index.Fields["zoneId"] = 1
	encoded, err := json.Marshal(index)
	if err != nil {
		t.Fatal(err)
	}
	var restored Index
	if err = json.Unmarshal(encoded, &restored); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(restored.Columns(), []string{"zoneId", "code"}) || restored.Fields["code"] != -1 || !restored.Options.Unique {
		t.Fatal("lost reviewed column order or options")
	}
	for _, raw := range []string{`{}`, `{"fields":{}}`, `{"fields":{"x":1,"x":-1}}`, `{"fields":{"x":0}}`, `{"fields":{"x":1},"unknown":true}`} {
		if json.Unmarshal([]byte(raw), &restored) == nil {
			t.Fatal("invalid index accepted")
		}
		if !slices.Equal(restored.Columns(), []string{"zoneId", "code"}) {
			t.Fatal("failed edit replaced prior state")
		}
	}
}

func TestIndexRebuildIsDeterministic(t *testing.T) {
	var index Index
	if err := json.Unmarshal([]byte(`{"fields":{"oldId":1,"previous":1}}`), &index); err != nil {
		t.Fatal(err)
	}
	index.Fields = map[string]IndexDirection{"title": TextIndex, "label": -1}
	if !slices.Equal(index.Columns(), []string{"label", "title"}) {
		t.Fatal("new keys not consistently ordered")
	}
	module := Module{Spec: Spec{Display: []string{"label"}, Indexes: []Index{index}}}
	module.Indexes[0].Options.Partial = map[string]any{"active": true}
	if !module.NeedsLookupIndex() {
		t.Fatal("filtered prefix should not replace an unrestricted lookup")
	}
	module.Fields = map[string]Field{"label": {Unique: true}}
	if module.NeedsLookupIndex() {
		t.Fatal("redundant index for unique display field")
	}
}

func TestDeadlineCalendarUsesScheduledLocalDate(t *testing.T) {
	s := DeadlineSchedule{Zone: "Africa/Dar_es_Salaam", First: "2026-12-24T21:00:00Z", Backoff: 3600, SkipAfter: 10080}
	c := &WorkflowCalendar{Weekdays: []int{5}}
	if !s.validTiming(c) {
		t.Fatal("local Friday not recognized")
	}
	c.Holidays = []string{"2026-12-25"}
	if s.validTiming(c) {
		t.Fatal("working through local holiday")
	}
	for _, edit := range []func(*DeadlineSchedule){
		func(s *DeadlineSchedule) { s.Backoff++ }, func(s *DeadlineSchedule) { s.SkipAfter++ },
		func(s *DeadlineSchedule) { s.Zone = "Invalid/Unknown" }, func(s *DeadlineSchedule) { s.Minutes = 5 },
		func(s *DeadlineSchedule) { s.First = "2026-12-24T21:00:00.001Z" }, func(s *DeadlineSchedule) { s.Zone = "" },
	} {
		other := s
		edit(&other)
		if other.validTiming(nil) {
			t.Fatal("invalid schedule accepted")
		}
	}
	s.Zone = ""
	s.Minutes = 5
	if !s.validTiming(nil) {
		t.Fatal("lost legacy interval schedule")
	}
}
