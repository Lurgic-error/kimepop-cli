package scaffold

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWorkspaceLaunch(t *testing.T) {
	cli := filepath.Join(t.TempDir(), "kimepop-go")
	if b, err := exec.Command("go", "build", "-o", cli, "../../cmd/kimepop-go").CombinedOutput(); err != nil {
		t.Fatal(err, string(b))
	}
	t.Chdir(t.TempDir())
	write(t, "manifest.json", `{"services":[{"name":"alpha","contractVersion":"v1.0.0"},{"name":"beta","requires":{"alpha":"v1.0.0"}},{"name":"outside","runtime":"external"}]}`)
	run(t, true, "workspace", "manifest.json", "tree")
	mustContain(t, read(t, "tree/compose.json"), "postgres:17", "POSTGRES_PASSWORD", "127.0.0.1", "alpha", "beta")
	if err := os.Mkdir("settings", 0700); err != nil {
		t.Fatal(err)
	}
	port := func() int {
		l, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer l.Close()
		return l.Addr().(*net.TCPAddr).Port
	}
	a, b := port(), port()
	for b == a {
		b = port()
	}
	set := func(name string, p int) {
		file := "settings/" + name + ".json"
		write(t, file, fmt.Sprintf(`{"PORT":"%d","DATABASE_URL":"%s","JWT_AUDIENCE":"%s"}`, p, name, name))
		if err := os.Chmod(file, 0600); err != nil {
			t.Fatal(err)
		}
	}
	set("alpha", a)
	set("beta", a)
	args := []string{"workspace", "up", "tree", "--env-dir", "settings"}
	run(t, false, append(args, "--dry-run")...)
	set("beta", b)
	run(t, false, append(args, "--services", "outside", "--dry-run")...)
	run(t, false, append(args, "--services", "unknown", "--dry-run")...)
	plan := run(t, true, append(args, "--services", "alpha", "--dry-run")...)
	if strings.Contains(plan, "beta") {
		t.Fatal("selected unrequested service")
	}
	mustContain(t, plan, "alpha")
	if err := os.Chmod("settings/beta.json", 0644); err != nil {
		t.Fatal(err)
	}
	run(t, false, append(args, "--dry-run")...)
	set("beta", b)
	// Replace only the disposable test composition roots. Real enterprise
	// binaries are covered by TestWorkspaceProcess with mTLS and tenant scope.
	write(t, "tree/services/alpha/main.go", `package main
 import("net/http";"os")
 func main(){if os.Getenv("LEAK")!=""||os.Getenv("JWT_AUDIENCE")!="alpha"{panic("crossed configuration")}
 http.ListenAndServe(os.Getenv("HOST")+":"+os.Getenv("PORT"),http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){w.Write([]byte("alpha"))}))}`)
	write(t, "tree/services/beta/main.go", fmt.Sprintf(`package main
 import("time";"net/http";"io";"os")
 func main(){if os.Getenv("LEAK")!=""||os.Getenv("JWT_AUDIENCE")!="beta"{panic("bad environment")}
 for range 100{r,err:=http.Get("http://127.0.0.1:%d/");if err==nil{data,_:=io.ReadAll(r.Body);r.Body.Close();os.WriteFile("received",data,0600);break};time.Sleep(time.Millisecond*100)}
 select{} }`, a))
	t.Setenv("LEAK", "must-not-pass")
	c := exec.Command(cli, args...)
	if err := c.Start(); err != nil {
		t.Fatal(err)
	}
	defer c.Process.Kill()
	done := make(chan error, 1)
	go func() { done <- c.Wait() }()
	for range 900 {
		select {
		case err := <-done:
			t.Fatal("unexpected exit", err)
		default:
		}
		if data, err := os.ReadFile("tree/services/beta/received"); err == nil && string(data) == "alpha" {
			break
		}
		time.Sleep(time.Millisecond * 100)
	}
	if err := c.Process.Signal(os.Interrupt); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("did not stop children")
	}
	if read(t, "tree/services/beta/received") != "alpha" {
		t.Fatal("missing response")
	}
}
