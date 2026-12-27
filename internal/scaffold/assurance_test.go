//go:build assurance

package scaffold

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestLiveGeneratedKit(t *testing.T) {
	service := t.TempDir()
	script, err := filepath.Abs("../../scripts/verify-generated-kit.sh")
	if err != nil {
		t.Fatal(err)
	}
	cli := filepath.Join(service, "kimepop-go")
	if data, err := exec.Command("go", "build", "-trimpath", "-o", cli, "../../cmd/kimepop-go").CombinedOutput(); err != nil {
		t.Fatal(err, string(data))
	}
	t.Chdir(service)
	run(t, true, "new", "example", "--db", "sqlite")
	t.Chdir("example")
	run(t, true, "m", "ticket", "--fields", "title:string!", "--statuses", "draft,published")
	run(t, true, "testkit")
	c := exec.Command("sh", script)
	c.Env = append(os.Environ(), "PATH="+service+string(os.PathListSeparator)+os.Getenv("PATH"))
	data, err := c.CombinedOutput()
	if err != nil {
		t.Fatal(err, string(data))
	}
	mustContain(t, string(data), "PASS: TestPostgresRecovery", "mutation detected", "PASS load", "PASS stress", "PASS soak", "PASS regression threshold")
	t.Log(string(data))
}
