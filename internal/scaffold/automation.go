package scaffold

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type projectConventions struct {
	Domain   string   `json:"domain,omitempty"`
	Files    bool     `json:"files,omitempty"`
	Statuses []string `json:"statuses,omitempty"`
}

func interactive(cmd string, in io.Reader, out io.Writer) error {
	scanner := bufio.NewScanner(in)
	ask := func(prompt string) string {
		fmt.Fprint(out, prompt, " ")
		if !scanner.Scan() {
			return ""
		}
		return strings.TrimSpace(scanner.Text())
	}
	name := ask("Name?")
	if cmd == "add-module" {
		fields := ask("Fields (comma-separated)?")
		fmt.Fprint(out, "Statuses (comma-separated, optional)? ")
		if !scanner.Scan() || name == "" || fields == "" || strings.HasPrefix(name, "-") {
			return errors.New("expected module name, fields and status response")
		}
		return Run([]string{cmd, name, "--fields=" + fields, "--statuses=" + strings.TrimSpace(scanner.Text())}, out)
	}
	db := ask("Database [postgres], sqlite, mongodb, mysql, sqlserver or oracle?")
	if db == "" {
		db = "postgres"
	}
	answer := strings.ToLower(ask("Enterprise mode (y/n)?"))
	if name == "" || strings.HasPrefix(name, "-") || answer != "y" && answer != "n" {
		return errors.New("expected a project name and explicit enterprise choice")
	}
	return Run([]string{cmd, name, "--db=" + db, fmt.Sprintf("--enterprise=%t", answer == "y")}, out)
}

// Keep the CLI help and the offline command check on the same allowlist.
const offlineCommands = `version spec-schema completion handbook new create-project init m add-module
  add-sub-module add-iam generate g validate lint fmt doctor inspect graph
  routes plan diff spec-migrate spec-diff sdk testkit contract docs build
  package workflow extension add remove`

// OfflineCommand applies to a single CLI process. Build steps use the local
// toolchain and module cache only. It does not sandbox authored Go programs.
func OfflineCommand(args []string) error {
	if len(args) == 0 || !slices.Contains(strings.Fields(offlineCommands), args[0]) {
		return errors.New("command unavailable offline")
	}
	for key, value := range map[string]string{"GOPROXY": "off", "GONOPROXY": "none", "GOSUMDB": "off", "GOTOOLCHAIN": "local", "GOVCS": "*:off"} {
		if err := os.Setenv(key, value); err != nil {
			return err
		}
	}
	return nil
}

func (p project) upgradeReport(out io.Writer) error {
	if err := p.resolve(); err != nil {
		return err
	}
	files, err := p.render("upgrade", "", false, false)
	if err != nil {
		return err
	}
	var buf strings.Builder
	if err = files.apply(p.root, "upgrade", options{dry: true}, &buf); err != nil {
		return err
	}
	root, err := os.OpenRoot(p.root)
	if err != nil {
		return err
	}
	defer root.Close()
	state, err := loadState(root, "inspect")
	if err != nil {
		return err
	}
	authored := []string{}
	for _, name := range slices.Sorted(maps.Keys(state.Authored)) {
		data, err := root.ReadFile(name)
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		if err != nil || contentHash(data) != state.Authored[name] {
			authored = append(authored, name)
		}
	}
	changes := []string{}
	for line := range strings.Lines(buf.String()) {
		changes = append(changes, strings.TrimSpace(line))
	}
	return json.NewEncoder(out).Encode(object{"current": state.Version, "target": version, "authored": authored, "changes": changes})
}

func (p project) workflow(args []string, dry bool, out io.Writer) error {
	if args[0] != "show" && args[0] != "check" && args[0] != "set" {
		return p.design(args, dry, out)
	}
	if err := p.resolve(); err != nil {
		return err
	}
	key := args[1]
	m, ok := p.modules[key]
	if !ok || len(m.Statuses) == 0 {
		return errors.New("expected module with statuses")
	}
	switch {
	case args[0] == "show" && len(args) == 2:
		return json.NewEncoder(out).Encode(object{"initial": m.InitialStatus, "statuses": m.Statuses, "transitions": m.Transitions, "managed": m.ManagedStatuses})
	case args[0] == "check" && len(args) == 4:
		from, to := args[2], args[3]
		if !slices.Contains(m.Statuses, from) || !slices.Contains(m.Statuses, to) || from != to && m.Transitions != nil && !slices.Contains(m.Transitions[from], to) {
			return errors.New("transition absent")
		}
		fmt.Fprintln(out, "transition exists in graph")
		return nil
	case args[0] == "set" && len(args) == 3:
		if !workflowEditable(m) || len(m.ManagedStatuses)+len(m.CustomActions) > 0 ||
			m.WorkflowPolicy != nil || m.RuleLibrary != nil || m.RecordScope != "" ||
			m.ContextPolicy != nil || !slices.Contains(m.Actions, "changeStatus") {
			return errors.New("protected workflow. Review workflow show MODULE --managed or edit the original source")
		}
	default:
		return errors.New("expected workflow show, check or set")
	}
	edges, err := readWorkflowGraph(args[2])
	if err != nil {
		return err
	}
	var transitions map[string][]string
	if schema.CheckJSON(edges) != nil || json.Unmarshal(edges, &transitions) != nil || len(transitions) == 0 {
		return errors.New("expected nonempty transition graph")
	}
	for from, list := range transitions {
		if list == nil {
			return errors.New("expected list of destinations")
		}
		seen := make(map[string]bool, len(list))
		for _, v := range list {
			if from != v && m.Transitions != nil && !slices.Contains(m.Transitions[from], v) {
				return errors.New("review wider transitions in the original source")
			}
			if seen[v] {
				return errors.New("duplicate transition")
			}
			seen[v] = true
		}
	}
	root, err := os.OpenRoot(p.root)
	if err != nil {
		return err
	}
	defer root.Close()
	name := path.Join("internal/modules", key, m.Entity+".spec.json")
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return errors.New("workflow set requires a local JSON spec")
	}
	raw, err := root.ReadFile(name)
	if err != nil {
		return err
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal(raw, &obj) != nil || obj["imports"] != nil || obj["overrides"] != nil {
		return errors.New("edit composed workflows at their source")
	}
	s := p.specs[key]
	// The project was resolved before the graph was loaded. Never merge a
	// proposal into a different declaration that appeared in the meantime.
	read, err := readSpecUsing(p.root, filepath.Join(p.root, name), p.extensions)
	if err != nil || !reflect.DeepEqual(s, read) {
		return errors.New("workflow source changed")
	}
	s.Transitions = transitions
	p.specs[key] = s
	if err = p.resolve(); err != nil {
		return err
	}
	next := p.modules[key].Transitions
	if err := p.workflowDeliveries(root, key, next); err != nil {
		return err
	}
	if maps.EqualFunc(m.Transitions, next, slices.Equal[[]string]) {
		fmt.Fprintln(out, "No change to", name)
		return nil
	}
	if dry {
		fmt.Fprintln(out, "would update", name)
		return json.NewEncoder(out).Encode(object{"before": m.Transitions, "after": next})
	}
	obj["transitions"] = edges
	backup, err := saveWorkflow(root, name, info, raw, pretty(obj), args[2], edges)
	if err != nil {
		return err
	}
	fmt.Fprintln(out, "Backup", backup)
	fmt.Fprintln(out, "updated", name, "run generate to refresh the service")
	return nil
}
