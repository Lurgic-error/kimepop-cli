package process

import (
	"testing"
	"time"
)

func instant(s string) time.Time {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		panic(err)
	}
	return t
}
func weekday() Calendar {
	w := map[time.Weekday][]Shift{}
	for d := time.Monday; d <= time.Friday; d++ {
		w[d] = []Shift{{540, 720}, {780, 1020}}
	}
	return Calendar{Region: "north", Version: 1, Zone: "America/New_York", Week: w, Exceptions: map[string][]Shift{"2026-03-09": nil, "2026-03-14": {{480, 600}}}}
}

func TestWorkingCalendar(t *testing.T) {
	c := weekday()
	start := instant("2026-03-06T16:30:00-05:00")
	due, err := c.Deadline(start, 4*time.Hour)
	if err != nil || !due.Equal(instant("2026-03-10T13:30:00-04:00")) {
		t.Fatal(due, err)
	}
	elapsed, err := c.WorkingTime(start, due)
	if err != nil || elapsed != 4*time.Hour {
		t.Fatal(elapsed, err)
	}
	if days, err := c.WorkingDays(start, instant("2026-03-14T12:00:00-04:00")); err != nil || days != 6 {
		t.Fatal(days, err)
	}
	south := weekday()
	south.Region = "south"
	south.Exceptions = nil
	earlier, err := south.Deadline(start, 4*time.Hour)
	if err != nil || !earlier.Equal(instant("2026-03-09T13:30:00-04:00")) {
		t.Fatal(earlier, err)
	}
	for _, mutate := range []func(*Calendar){
		func(c *Calendar) { c.Zone = "Other/Invalid" },
		func(c *Calendar) { c.Zone = "Local" },
		func(c *Calendar) { c.Version = 0 },
		func(c *Calendar) { c.Exceptions["2026-02-29"] = nil },
		func(c *Calendar) { c.Week[time.Friday] = []Shift{{420, 500}, {450, 510}} },
		func(c *Calendar) { c.Week[time.Friday] = []Shift{{100, 100}} },
		func(c *Calendar) { c.Week[8] = []Shift{{0, 60}} },
		func(c *Calendar) { c.Week = nil },
	} {
		bad := weekday()
		mutate(&bad)
		if _, err := bad.Deadline(start, time.Minute); err == nil {
			t.Fatal("invalid calendar accepted", bad)
		}
	}
	if _, err := c.WorkingTime(due, start); err == nil {
		t.Fatal("clock reversal")
	}
	if _, err := c.Deadline(start, -time.Minute); err == nil {
		t.Fatal("negative duration")
	}
	c.Week[time.Sunday] = []Shift{{60, 240}}
	x, err := c.Deadline(instant("2026-03-08T01:00:00-05:00"), 2*time.Hour)
	if err != nil || !x.Equal(instant("2026-03-08T04:00:00-04:00")) {
		t.Fatal(x, err)
	}
}

func TestCalendarHistory(t *testing.T) {
	c := weekday()
	var book CalendarBook
	start := instant("2026-03-06T16:30:00-05:00")
	change := start.Add(time.Hour)
	if err := book.Publish(c, start); err != nil {
		t.Fatal(err)
	}
	c.Version = 2
	c.Week[time.Friday][0].Start = 0
	c.Exceptions = nil
	if err := book.Publish(c, change); err != nil {
		t.Fatal(err)
	}
	if book.Publish(c, change.Add(time.Minute)) == nil {
		t.Fatal("accepted duplicate revision")
	}
	if _, err := book.At("north", start.Add(-1)); err == nil {
		t.Fatal("future calendar")
	}
	if _, err := book.At("east", start); err == nil {
		t.Fatal("cross-region")
	}
	first, err := book.At("north", start)
	if err != nil || first.Version != 1 || first.Week[time.Friday][0].Start != 540 {
		t.Fatal(first, err)
	}
	first.Week[time.Friday][0].Start = 260
	again, _ := book.At("north", start)
	if again.Week[time.Friday][0].Start != 540 {
		t.Fatal("mutated published calendar")
	}
	latest, err := book.At("north", change)
	if err != nil || latest.Version != 2 {
		t.Fatal(latest, err)
	}
}
