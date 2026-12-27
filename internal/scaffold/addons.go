package scaffold

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/Lurgic-error/kimepop-cli"
)

const optionalPackages = "payments ledger geo cases licensing inspections syncing locale exchange assist adapters"

func (p project) installPackage(name string, dry bool, out io.Writer) error {
	if !slices.Contains(strings.Fields(optionalPackages), name) {
		return fmt.Errorf("choose a bundled package from %s", optionalPackages)
	}
	dir := "internal/addons/" + name
	entries, err := kimepop.Assets.ReadDir(dir)
	if err != nil {
		return err
	}
	files := plan{}
	if name == "adapters" {
		module := "kimepop.local/" + p.Name
		manifest, checksums, err := runtimeManifest(name, bytes.Replace(asset("go.mod"), []byte(source), []byte(module), 1), asset("go.sum"))
		if err != nil {
			return err
		}
		files["go.mod"] = fileData(manifest)
		files["go.sum"] = fileData(checksums)
		if err := p.mergeManifest(files, module, true); err != nil {
			return err
		}
	}
	for _, entry := range entries {
		path := dir + "/" + entry.Name()
		data := bytes.ReplaceAll(asset(path), []byte(source), []byte("kimepop.local/"+p.Name))
		if prior, err := os.ReadFile(filepath.Join(p.root, path)); err == nil && !bytes.Equal(prior, data) {
			return fmt.Errorf("preserving local changes in %s", path)
		} else if err != nil && !os.IsNotExist(err) {
			return err
		}
		files[path] = fileData(data)
	}
	return files.apply(p.root, "extension", options{dry: dry}, out)
}
