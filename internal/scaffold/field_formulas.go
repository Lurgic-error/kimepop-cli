package scaffold

import (
	"bytes"
	"errors"
	"os"
)

// A maintenance actor cannot impersonate a record principal. Refuse
// policy extensions and any authored scope or validation hooks.
func (p project) reviewFormulaSource(key string) error {
	denied := errors.New("custom policy or validation requires a custom migration")
	m, ok := p.modules[key]
	if !ok || p.Enterprise || len(p.extensions.pins) > 0 || m.IAM {
		return denied
	}
	for _, f := range p.specs[key].Fields {
		if f.Computed != nil && (!f.Public() || f.Locked()) {
			return denied
		}
	}
	files, err := p.render("generate", key, false, false)
	if err != nil {
		return denied
	}
	root, err := os.OpenRoot(p.root)
	if err != nil {
		return denied
	}
	defer root.Close()
	for _, file := range []string{"internal/modules/" + key + "/hooks.go", "internal/domain/" + key + "/rules.go", "internal/modules/" + key + "/module_gen.go", "internal/domain/" + key + "/entity_gen.go"} {
		content, err := root.ReadFile(file)
		if err != nil || len(files[file].data) == 0 || !bytes.Equal(content, files[file].data) {
			return denied
		}
	}
	return nil
}
