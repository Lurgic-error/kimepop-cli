package scaffold

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDevelopmentCommands(t *testing.T) {
	cli := filepath.Join(t.TempDir(), "kimepop-go")
	if data, err := exec.Command("go", "build", "-o", cli, "../../cmd/kimepop-go").CombinedOutput(); err != nil {
		t.Fatal(err, string(data))
	}
	t.Chdir(t.TempDir())
	run(t, true, "new", "demo", "--db", "sqlite")
	t.Chdir("demo")
	run(t, true, "m", "office")
	t.Setenv("APP_ENV", "production")
	run(t, false, "dev")
	t.Setenv("APP_ENV", "development")
	t.Setenv("DATABASE_URL", "demo.db")
	t.Setenv("AUTH_MODE", "dev")
	t.Setenv("HOST", "127.0.0.1")
	for _, command := range []string{"dev", "serve"} {
		t.Run(command, func(t *testing.T) {
			listener, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			address := listener.Addr().String()
			listener.Close()
			t.Setenv("PORT", strings.Split(address, ":")[1])
			marker := func(value string) {
				write(t, "marker.go", fmt.Sprintf("package main\nimport \"os\"\nfunc init(){os.WriteFile(\"marker.txt\",[]byte(%q),0600)}", value))
			}
			marker(command)
			c := exec.Command(cli, command)
			if err := c.Start(); err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() { done <- c.Wait() }()
			defer func() {
				if c.Process != nil {
					c.Process.Kill()
				}
			}()
			await := func(value string) {
				t.Helper()
				client := http.Client{Timeout: time.Second}
				for range 600 {
					select {
					case err := <-done:
						t.Fatalf("early exit %v", err)
					default:
					}
					data, _ := os.ReadFile("marker.txt")
					if string(data) == value {
						res, err := client.Get("http://" + address + "/ready")
						if err == nil {
							res.Body.Close()
							if res.StatusCode == 200 {
								return
							}
						}
					}
					time.Sleep(100 * time.Millisecond)
				}
				t.Fatal("service did not become ready")
			}
			await(command)
			if command == "dev" {
				write(t, "marker.go", "invalid")
				time.Sleep(1500 * time.Millisecond)
				await(command)
				marker("reloaded")
				await("reloaded")
			}
			if err := c.Process.Signal(os.Interrupt); err != nil {
				t.Fatal(err)
			}
			select {
			case err := <-done:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(15 * time.Second):
				t.Fatal("shutdown timeout")
			}
		})
	}
	run(t, false, "seed", "--dry-run")
	run(t, true, "add-iam")
	t.Setenv("IAM_ADMIN_EMAIL", "synthetic@example.org")
	t.Setenv("DATABASE_URL", "seed.db")
	c := exec.Command(cli, "seed")
	c.Stdin = strings.NewReader("temporary-" + t.Name() + "\n")
	if data, err := c.CombinedOutput(); err != nil || !strings.Contains(string(data), "IAM initialized") {
		t.Fatal("failed to seed local IAM", err)
	}
}
