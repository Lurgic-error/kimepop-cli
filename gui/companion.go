package gui

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"
)

// Do not implicitly execute an npm shim installed in the project we are about
// to inspect. Resolve the installed CLI once, then launch its entry point with
// Node directly. An operator may explicitly select their checkout by path.
func installedProgram(name string) string {
	file, err := exec.LookPath(name)
	if err != nil || !filepath.IsAbs(file) {
		return ""
	}
	file, err = filepath.EvalSymlinks(file)
	if err != nil {
		return ""
	}
	wd, err := os.Getwd()
	if err != nil {
		return ""
	}
	wd, err = filepath.EvalSymlinks(wd)
	if err != nil {
		return ""
	}
	if rel, err := filepath.Rel(wd, file); err == nil && filepath.IsLocal(rel) {
		return ""
	}
	return file
}

// A global npm installation might be older than this Go binary. Match the
// shared design format before using it for the default console. This check
// provides compatibility, not a signature: PATH and explicit overrides must
// belong to the local operator.
func installedConsole() (string, string) {
	script := os.Getenv("KIMEPOP_NODE_CLI")
	if script == "" {
		script = installedProgram("kimepop")
		if runtime.GOOS == "windows" && strings.EqualFold(filepath.Ext(script), ".cmd") {
			script = filepath.Join(filepath.Dir(script), "node_modules", "kimepop", "bin", "cli.js")
		}
	}
	if !filepath.IsAbs(script) {
		return "", ""
	}
	script, err := filepath.EvalSymlinks(script)
	if err != nil || filepath.Base(script) != "cli.js" || filepath.Base(filepath.Dir(script)) != "bin" {
		return "", ""
	}
	root := filepath.Dir(filepath.Dir(script))
	var pkg struct {
		Name string
		Bin  map[string]string
	}
	data, err := os.ReadFile(filepath.Join(root, "package.json"))
	if err != nil || json.Unmarshal(data, &pkg) != nil || pkg.Name != "kimepop" || pkg.Bin["kimepop"] != "bin/cli.js" {
		return "", ""
	}
	design, err := web.ReadFile("web/design.mjs")
	other, readErr := os.ReadFile(filepath.Join(root, "gui", "web", "design.mjs"))
	if err != nil || readErr != nil || !bytes.Equal(design, other) {
		return "", ""
	}
	if file, err := os.Stat(filepath.Join(root, "gui", "server.js")); err != nil || !file.Mode().IsRegular() {
		return "", ""
	}
	return installedProgram("node"), script
}

// Profile input belongs to the operator. Require the same setup guide as
// this build and refuse a companion in the service being provisioned, even
// for an explicit path. As for installedConsole, the installation is trusted.
func matchingOperatorCommand(script, command, view string) bool {
	cwd, err := os.Getwd()
	if err != nil {
		return false
	}
	cwd, err = filepath.EvalSymlinks(cwd)
	if err != nil {
		return false
	}
	if rel, err := filepath.Rel(cwd, script); err == nil && filepath.IsLocal(rel) {
		return false
	}
	root := filepath.Dir(filepath.Dir(script))
	if info, err := os.Lstat(filepath.Join(root, "commands", command)); err != nil || !info.Mode().IsRegular() {
		return false
	}
	guide, err := web.ReadFile("web/" + view)
	other, readErr := os.ReadFile(filepath.Join(root, "gui", "web", view))
	return err == nil && readErr == nil && bytes.Equal(guide, other)
}

// RunCompanion shares the console's design and service maintenance commands.
func RunCompanion(args []string) error {
	profile := len(args) > 0 && args[0] == "oidc-profile"
	if profile && (len(args) != 2 || !slices.Contains([]string{"--template", "--install", "--check", "--help", "-h"}, args[1])) {
		return fmt.Errorf("choose one of --template, --install or --check. Pipe private JSON to --install on standard input")
	}
	if len(args) > 0 && (profile || args[0] == "source-history" || args[0] == "recover-source" || args[0] == "workspace-status" || args[0] == "tenant-operation") {
		// These commands run inside a potentially incomplete project. Use the
		// verified console entry point, never a project-local PATH shim.
		node, script := installedConsole()
		if node == "" || script == "" || profile && !matchingOperatorCommand(script, "oidcProfile.js", "oidc-access.js") ||
			args[0] == "tenant-operation" && !matchingOperatorCommand(script, "tenantOperation.js", "tenant-transfer.js") {
			feature := "source history"
			if args[0] == "workspace-status" {
				feature = "workspace status"
			} else if args[0] == "tenant-operation" {
				feature = "tenant operation"
			} else if profile {
				feature = "OIDC profile setup"
			}
			return fmt.Errorf("%s needs the matching Node.js kimepop CLI on PATH or an absolute KIMEPOP_NODE_CLI path", feature)
		}
		if err := runCompanion(node, script, args); err != nil {
			// The companion reported the reason. Avoid exposing filesystem
			// paths or suggesting an installation error for a rejected save.
			return fmt.Errorf("%s failed", args[0])
		}
		return nil
	}
	name := "kimepop"
	if script := os.Getenv("KIMEPOP_NODE_CLI"); script != "" {
		return runCompanion("node", script, args)
	}
	return runCompanion(name, "", args)
}

func runCompanion(name, script string, args []string) error {
	binary, err := os.Executable()
	if err != nil {
		return err
	}
	argv := args
	if script != "" {
		argv = append([]string{script}, argv...)
	}
	ctx := context.Background()
	if len(args) > 0 && args[0] == "gui" {
		var stop context.CancelFunc
		ctx, stop = signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
		defer stop()
	}
	cmd := exec.CommandContext(ctx, name, argv...)
	if ctx.Done() != nil && runtime.GOOS != "windows" {
		// Let the listener stop managed servers and release job locks before
		// the CLI exits, even when only the parent receives SIGTERM.
		cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
		cmd.WaitDelay = 30 * time.Second
	}
	cmd.Env = append(os.Environ(), "KIMEPOP_GO="+binary)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil && ctx.Err() == nil {
		return fmt.Errorf("this command needs the matching Node.js kimepop CLI on PATH or KIMEPOP_NODE_CLI: %w", err)
	}
	return nil
}
