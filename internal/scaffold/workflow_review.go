package scaffold

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/integration"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

var errWorkflowChanged = errors.New("workflow source, proposal or approval changed. Review with --managed --dry-run again")

// Include the generated runtime, roles, all declarations, authored hooks and
// delivery contracts. Backup and temporary publication files are excluded.
// No compiler command or code from the project runs during review or save.
func workflowSnapshot(root *os.Root) (string, error) {
	available := int64(256 << 20)
	h := sha256.New()
	err := fs.WalkDir(root.FS(), ".", func(name string, item fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if name == "." {
			dir, err := root.Open(".")
			if err != nil {
				return errWorkflowChanged
			}
			defer dir.Close()
			info, err := dir.Stat()
			current, readErr := os.Stat(root.Name())
			if err != nil || readErr != nil || !os.SameFile(info, current) {
				return errWorkflowChanged
			}
			id, err := workflowFileIdentity(dir, info)
			if err != nil {
				return err
			}
			fmt.Fprintln(h, id)
			return nil
		}
		top, _, _ := strings.Cut(name, "/")
		if top != "internal" && top != "integrations" && top != ".kimepop" && name != "kimepop.json" && name != "go.mod" && name != "go.sum" {
			if item.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if item.IsDir() {
			if name == ".kimepop/.gui-backups" {
				return fs.SkipDir
			}
			return nil
		}
		if !item.Type().IsRegular() {
			return errWorkflowChanged
		}
		if !slices.Contains([]string{".go", ".mod", ".sum", ".json", ".yaml", ".yml", ".sql"}, path.Ext(name)) {
			return nil
		}
		info, err := item.Info()
		if err != nil || info.Size() > 16<<20 || info.Size() < 0 {
			return errWorkflowChanged
		}
		available -= info.Size() + int64(len(name)) + 1024
		if available < 0 {
			return errWorkflowChanged
		}
		fmt.Fprintf(h, "%q %d %d %d\n", name, info.Size(), info.Mode(), info.ModTime().UnixNano())
		f, err := root.Open(name)
		if err != nil {
			return errWorkflowChanged
		}
		n, err := io.Copy(h, io.LimitReader(f, info.Size()+1))
		current, statErr := f.Stat()
		id, identityErr := workflowFileIdentity(f, info)
		if f.Close() != nil || err != nil || statErr != nil || identityErr != nil || n != info.Size() ||
			!os.SameFile(info, current) || !info.ModTime().Equal(current.ModTime()) {
			return errWorkflowChanged
		}
		fmt.Fprintln(h, id)
		return nil
	})
	if err != nil {
		return "", errWorkflowChanged
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

// Both active and paused integrations keep their exact trigger. Narrowing a
// graph must never strand a delivery that the operator later enables.
func (p project) workflowDeliveries(root *os.Root, key string, edges map[string][]string) error {
	const file = "integrations/contracts.json"
	invalid := errors.New("review the service's installed deliveries in Architecture before changing transitions")
	info, err := root.Lstat(file)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > 32<<20 {
		return invalid
	}
	raw, err := root.ReadFile(file)
	if err != nil || schema.CheckJSON(raw) != nil {
		return invalid
	}
	cfg, err := integration.ParseContracts(raw)
	if err != nil || cfg.Service != p.Name {
		return invalid
	}
	for _, link := range cfg.Integrations {
		pair := link.Transition
		if link.Source == cfg.Service && link.SourceModule == key && pair != nil &&
			(len(pair) != 2 || !slices.Contains(edges[pair[0]], pair[1])) {
			return invalid
		}
	}
	return nil
}

// Keep all authored values and whitespace outside the two edited members.
// A RawMessage gives the exact value length even for nested objects.
func workflowPatch(raw []byte, before, after managedWorkflow) ([]byte, error) {
	changes := map[string]any{}
	if !reflect.DeepEqual(before.Transitions, after.Transitions) {
		changes["transitions"] = after.Transitions
	}
	if !reflect.DeepEqual(before.Policy, after.Policy) {
		changes["workflowPolicy"] = after.Policy
	}
	if len(changes) == 0 {
		return raw, nil
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	if token, err := dec.Token(); err != nil || token != json.Delim('{') {
		return nil, errWorkflowChanged
	}
	cursor := 0
	var out bytes.Buffer
	for dec.More() {
		token, err := dec.Token()
		if err != nil {
			return nil, errWorkflowChanged
		}
		name, ok := token.(string)
		var old json.RawMessage
		if !ok || dec.Decode(&old) != nil {
			return nil, errWorkflowChanged
		}
		if value, ok := changes[name]; ok {
			end := int(dec.InputOffset())
			out.Write(raw[cursor : end-len(old)])
			data, err := json.Marshal(value)
			if err != nil {
				return nil, err
			}
			out.Write(data)
			cursor = end
			delete(changes, name)
		}
	}
	if len(changes) > 0 {
		end := int(dec.InputOffset())
		out.Write(raw[cursor:end])
		for _, name := range []string{"transitions", "workflowPolicy"} {
			if val, ok := changes[name]; ok {
				data, err := json.Marshal(val)
				if err != nil {
					return nil, err
				}
				fmt.Fprintf(&out, ",\n  %q: ", name)
				out.Write(data)
			}
		}
		cursor = end
	}
	out.Write(raw[cursor:])
	if schema.CheckJSON(out.Bytes()) != nil {
		return nil, errWorkflowChanged
	}
	return out.Bytes(), nil
}

func (p project) reviewWorkflow(args []string, approval string, dry bool, out io.Writer) error {
	if err := p.resolve(); err != nil {
		return errors.New("check the workflow module declarations and permissions")
	}
	key := args[1]
	m, ok := p.modules[key]
	if !ok || len(m.Statuses) == 0 {
		return errors.New("expected a module with declared statuses")
	}
	encode := json.NewEncoder(out).Encode
	if args[0] == "check" {
		edge, err := workflowEdge(m, args[2], args[3])
		if err != nil {
			return err
		}
		return encode(edge)
	}
	root, err := os.OpenRoot(p.root)
	if err != nil {
		return errWorkflowChanged
	}
	defer root.Close()
	name := path.Join("internal/modules", key, m.Entity+".spec.json")
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 16<<20 {
		return errors.New("managed workflow editing requires a local JSON spec")
	}
	raw, err := root.ReadFile(name)
	var obj map[string]json.RawMessage
	if err != nil || schema.CheckJSON(raw) != nil || json.Unmarshal(raw, &obj) != nil || obj["imports"] != nil || obj["overrides"] != nil {
		return errors.New("edit composed workflows at their original source")
	}
	before := p.workflowDocument(m, name, raw)
	if args[0] == "show" {
		return encode(before)
	}
	if !workflowEditable(m) {
		return errors.New("review this protected lifecycle in the original source")
	}
	snapshot, err := workflowSnapshot(root)
	if err != nil {
		return err
	}
	source, err := readSpecUsing(p.root, filepath.Join(p.root, name), p.extensions)
	if err != nil || !reflect.DeepEqual(source, p.specs[key]) {
		return errWorkflowChanged
	}
	proposal, err := readWorkflowGraph(args[2])
	if err != nil {
		return err
	}
	after, err := workflowProposal(m, before, proposal)
	if err != nil {
		return err
	}
	source.Transitions, source.WorkflowPolicy = after.Transitions, after.Policy
	p.specs[key] = source
	p.modules = map[string]schema.Module{}
	if p.resolve() != nil {
		return errors.New("check the proposed transitions, action ownership, public fields and workflow policy")
	}
	if !reflect.DeepEqual(after, p.workflowDocument(p.modules[key], name, raw)) {
		return errors.New("the compiled workflow differs from the proposal")
	}
	if err := p.workflowDeliveries(root, key, after.Transitions); err != nil {
		return err
	}
	next, err := workflowPatch(raw, before, after)
	if err != nil {
		return err
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(fmt.Appendf(nil, "workflow.set.v1 %q %q %q %x %x", before.Revision, name, snapshot, sha256.Sum256(proposal), sha256.Sum256(next))))
	check := func() error {
		if latest, err := workflowSnapshot(root); err != nil || latest != snapshot {
			return errWorkflowChanged
		}
		return nil
	}
	if err = check(); err != nil {
		return err
	}
	changed := !bytes.Equal(raw, next)
	if dry {
		return encode(object{"before": before, "after": after, "changed": changed, "approval": digest, "file": name})
	}
	if approval != digest {
		return errWorkflowChanged
	}
	if !changed {
		return encode(object{"status": "unchanged", "file": name})
	}
	backup, err := saveWorkflow(root, name, info, raw, next, args[2], proposal, check)
	if err != nil {
		return err
	}
	return encode(object{"status": "updated", "file": name, "backup": backup, "requiresGeneration": true})
}
