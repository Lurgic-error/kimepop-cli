package scaffold

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

type serializedOutput struct {
	mu  sync.Mutex
	out io.Writer
}

func (s *serializedOutput) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.out.Write(p)
}

func developmentFingerprint(root string) (string, error) {
	hash := sha256.New()
	err := filepath.WalkDir(root, func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		name := entry.Name()
		if entry.IsDir() {
			if file != root && (strings.HasPrefix(name, ".") || name == "bin" || name == "node_modules" || name == "vendor") {
				return filepath.SkipDir
			}
			return nil
		}
		if !entry.Type().IsRegular() || !(strings.HasSuffix(name, ".go") || name == "go.mod" || name == "go.sum" || strings.HasSuffix(name, ".json")) {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		fmt.Fprintf(hash, "%q %d %d\n", file, info.Size(), info.ModTime().UnixNano())
		return nil
	})
	return fmt.Sprintf("%x", hash.Sum(nil)), err
}

type localProcess struct {
	cmd  *exec.Cmd
	done chan error
}

func (p *localProcess) stop() {
	if p == nil {
		return
	}
	_ = p.cmd.Process.Signal(os.Interrupt)
	select {
	case <-p.done:
	case <-time.After(12 * time.Second):
		p.cmd.Process.Kill()
		<-p.done
	}
}

func launchLocal(file, dir string, env []string, out io.Writer) (*localProcess, error) {
	cmd := exec.Command(file)
	cmd.Dir = dir
	cmd.Env = env
	cmd.Stderr = out
	cmd.Stdout = out
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	p := &localProcess{cmd, make(chan error, 1)}
	go func() { p.done <- cmd.Wait(); close(p.done) }()
	return p, nil
}

// Build a replacement before stopping the live child. A compiler error
// leaves the last successful build available until the next source edit.
func (p project) serve(reload bool, output io.Writer) error {
	if reload && os.Getenv("APP_ENV") != "development" {
		return errors.New("dev requires APP_ENV=development")
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	dir, err := os.MkdirTemp("", "kimepop-serve-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	out := &serializedOutput{out: output}
	var child *localProcess
	defer func() { child.stop() }()
	var previous string
	var done <-chan error
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	next := 0
	for {
		stamp := "once"
		if reload {
			stamp, err = developmentFingerprint(p.root)
			if err != nil {
				return err
			}
		}
		if previous != stamp {
			previous = stamp
			binary := filepath.Join(dir, fmt.Sprintf("service-%d.exe", next))
			c := exec.CommandContext(ctx, "go", "build", "-o", binary, ".")
			c.Dir = p.root
			c.Stdout = out
			c.Stderr = out
			if err = c.Run(); ctx.Err() != nil {
				return nil
			} else if err != nil {
				if !reload || child == nil {
					return err
				}
				fmt.Fprintln(out, "Build failed. Keeping previous service.")
			} else {
				child.stop()
				env := os.Environ()
				if reload {
					env = append(env, "HOST=127.0.0.1")
				}
				child, err = launchLocal(binary, p.root, env, out)
				if err != nil {
					return err
				}
				done = child.done
				next = 1 - next
			}
		}
		select {
		case <-ctx.Done():
			return nil
		case err := <-done:
			child = nil
			return err
		case <-ticker.C:
		}
	}
}
