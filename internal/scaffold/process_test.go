package scaffold

import (
	"os/exec"
	"testing"
)

func TestGeneratedBusinessCalendar(t *testing.T) {
	startProject(t)
	run(t, true, "m", "ticket")
	write(t, "internal/modules/ticket/calendar_test.go", `package module
import (
 "testing"
 "time"
 "kimepop.local/inventory/internal/process"
)
func TestDeadline(t *testing.T){
 cal:=process.Calendar{Region:"east",Version:1,Zone:"Africa/Dar_es_Salaam",Week:map[time.Weekday][]process.Shift{time.Monday:{{Start:540,End:1020}}}}
 at:=time.Date(2026,3,9,6,0,0,0,time.UTC)
 due,err:=cal.Deadline(at,time.Hour)
 if err!=nil||!due.Equal(at.Add(time.Hour)){t.Fatal(due,err)}
}
`)
	run(t, true, "g")
	c := exec.Command("go", "test", "./internal/modules/ticket")
	if b, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(b))
	}
}
