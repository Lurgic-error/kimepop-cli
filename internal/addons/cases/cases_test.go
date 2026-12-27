package cases

import (
	"testing"
	"time"
)

func TestCaseRegister(t *testing.T) {
	now := time.Now().UTC()
	c, err := Register("west", 42, "complaint", "investigator", true)
	if err != nil || c.Number != "west-42" {
		t.Fatal(c, err)
	}
	owner := Actor{"west", "investigator"}
	cmd := func(k, v string) Event { return Event{k, v, now} }
	for _, a := range []Actor{{"east", "investigator"}, {"west", "other"}} {
		if _, err = c.Report(a); err == nil || c.Record(a, cmd("note", "unsafe")) == nil {
			t.Error("confidential access")
		}
	}
	for _, kind := range []string{"participant", "related", "task", "note", "hearing", "appointment", "evidence", "custody", "decision", "appeal", "corrective", "close", "reopen"} {
		if err = c.Record(owner, cmd(kind, "item")); err != nil {
			t.Fatal(kind, err)
		}
	}
	report, err := c.Report(owner)
	if err != nil || len(report.Timeline) != 13 || len(report.Custody["item"]) != 2 || report.Closed {
		t.Fatal(report, err)
	}
	if c.Record(owner, cmd("custody", "missing")) == nil {
		t.Fatal("unknown evidence")
	}
	if err = c.Record(owner, cmd("assign", "next")); err != nil {
		t.Fatal(err)
	}
	if _, err = c.Report(owner); err == nil {
		t.Error("previous owner")
	}
}
