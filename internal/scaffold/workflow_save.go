package scaffold

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path"

	"github.com/google/uuid"
)

// The same input bounds apply on preview, publication, and the final recheck.
func readWorkflowGraph(name string) ([]byte, error) {
	const limit = 1 << 20
	invalid := errors.New("choose a regular workflow graph file up to 1 MiB without symbolic links")
	info, err := os.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
		return nil, invalid
	}
	f, err := os.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	current, err := f.Stat()
	if err != nil || !os.SameFile(info, current) || current.Size() != info.Size() {
		return nil, invalid
	}
	graph, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(graph)) != info.Size() {
		return nil, invalid
	}
	return graph, nil
}

// Use the same private original-file layout as the GUI and the Node CLI.
// A local CLI backup has no console receipt and cannot authorize a restore.
func saveWorkflow(root *os.Root, name string, before os.FileInfo, original, next []byte, proposal string, graph []byte, guards ...func() error) (string, error) {
	const base = ".kimepop/.gui-backups"
	for _, dir := range []string{".kimepop", base} {
		if err := root.Mkdir(dir, 0700); err != nil && !os.IsExist(err) {
			return "", err
		}
		info, err := root.Lstat(dir)
		if err != nil || !info.IsDir() {
			return "", errors.New("check the workflow backup directories for links")
		}
	}
	const lock = base + "/.workflow.lock"
	hold, err := root.OpenFile(lock, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", errors.New("cannot reserve workflow edit. Check for an active writer or an interrupted save in " + base)
	}
	defer root.Remove(lock)
	if err := hold.Close(); err != nil {
		return "", err
	}
	const ignore = base + "/.gitignore"
	if info, err := root.Lstat(ignore); os.IsNotExist(err) {
		if err = saveWorkflowFile(root, ignore, []byte("*\n"), 0600); err != nil {
			return "", err
		}
	} else {
		if err != nil || !info.Mode().IsRegular() || info.Size() > 3 {
			return "", errors.New("check the workflow backup ignore rule")
		}
		data, err := root.ReadFile(ignore)
		if err != nil || string(data) != "*" && string(data) != "*\n" && string(data) != "*\r\n" {
			return "", errors.New("keep workflow backups out of source control using a single * rule")
		}
	}
	check := func() error {
		current, err := root.Lstat(name)
		if err != nil || !current.Mode().IsRegular() || !os.SameFile(current, before) || current.Mode() != before.Mode() {
			return errors.New("workflow source changed")
		}
		if data, err := root.ReadFile(name); err != nil || !bytes.Equal(data, original) {
			return errors.New("workflow source changed")
		}
		if data, err := readWorkflowGraph(proposal); err != nil || !bytes.Equal(data, graph) {
			return errors.New("workflow graph changed")
		}
		for _, verify := range guards {
			if err := verify(); err != nil {
				return err
			}
		}
		return nil
	}
	if err := check(); err != nil {
		return "", err
	}
	id, err := uuid.NewRandom()
	if err != nil {
		return "", err
	}
	dest := path.Join(base, id.String())
	if err := root.Mkdir(dest, 0700); err != nil {
		return "", err
	}
	if err := root.MkdirAll(path.Join(dest, path.Dir(name)), 0700); err != nil {
		return "", err
	}
	if err := saveWorkflowFile(root, path.Join(dest, name), original, before.Mode().Perm()); err != nil {
		return "", err
	}
	if err := saveWorkflowFile(root, path.Join(dest, "added.json"), []byte("[]"), 0600); err != nil {
		return "", err
	}
	if err := replaceSourceChecked(root, name, before.Mode().Perm(), next, check); err != nil {
		return "", fmt.Errorf("could not publish workflow. Compare the original in %s: %w", dest, err)
	}
	return dest, nil
}

func saveWorkflowFile(root *os.Root, name string, data []byte, mode os.FileMode) error {
	f, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if _, err = f.Write(data); err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync()
	}
	return errors.Join(err, f.Close())
}
