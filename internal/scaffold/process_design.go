package scaffold

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/Lurgic-error/kimepop-cli/internal/process"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func (p project) design(args []string, dry bool, out io.Writer) error {
	path := args[1]
	invalid := errors.New("invalid workflow command or document")
	if args[0] == "design" {
		if len(args) != 2 || filepath.Base(path) != path || filepath.Ext(path) != ".html" {
			return invalid
		}
		if _, err := os.Lstat(filepath.Join(p.root, path)); !os.IsNotExist(err) {
			return errors.New("new editor file required")
		}
		return plan{path: fileData(asset(projectAssets + "designer.html.tmpl"))}.apply(p.root, "design", options{dry: dry}, out)
	}
	if args[0] == "simulate" && len(args) != 3 || args[0] != "simulate" && len(args) != 2 {
		return invalid
	}
	read := func(path string) ([]byte, error) {
		file, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		defer file.Close()
		data, err := io.ReadAll(io.LimitReader(file, (1<<20)+1))
		if err != nil || len(data) > 1<<20 {
			return nil, invalid
		}
		return data, nil
	}
	if args[0] == "import-bpmn" {
		data, err := read(path)
		if err != nil {
			return err
		}
		w, err := process.ImportBPMN(bytes.NewReader(data))
		if err != nil {
			return err
		}
		return json.NewEncoder(out).Encode(w)
	}
	parse := func(name string, dst any) error {
		raw, err := read(name)
		if err != nil || schema.CheckJSON(raw) != nil {
			return invalid
		}
		d := json.NewDecoder(bytes.NewReader(raw))
		d.DisallowUnknownFields()
		return d.Decode(dst)
	}
	var workflow process.Workflow
	if err := parse(path, &workflow); err != nil {
		return err
	}
	if err := workflow.Validate(); err != nil {
		return err
	}
	switch args[0] {
	case "validate":
		fmt.Fprintln(out, "valid workflow", workflow.Name, workflow.Version)
	case "export-bpmn":
		xml, err := workflow.BPMN()
		if err != nil {
			return err
		}
		fmt.Fprintln(out, xml)
	case "simulate":
		var facts process.Facts
		if parse(args[2], &facts) != nil || facts == nil {
			return invalid
		}
		plan, err := workflow.Simulate(facts)
		if err != nil {
			return err
		}
		return json.NewEncoder(out).Encode(plan)
	default:
		return invalid
	}
	return nil
}
