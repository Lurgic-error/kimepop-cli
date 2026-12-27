package gui

import (
	"encoding/json"
	"errors"
	"io"
	"os"

	"github.com/Lurgic-error/kimepop-cli/internal/scaffold"
)

// BuildService consumes one already-partitioned service on stdin. This
// private worker never invokes another command and accepts no output path.
func BuildService(in io.Reader) error {
	body, err := io.ReadAll(io.LimitReader(in, (16<<20)+1))
	var service design
	if err != nil || len(body) > 16<<20 || json.Unmarshal(body, &service) != nil ||
		service.Runtime != "go" || service.IAM != "" || !service.valid() {
		return errors.New("invalid service plan")
	}
	parent, err := os.Getwd()
	if err != nil {
		return err
	}
	return service.createGoService(parent)
}

func (d design) createGoService(parent string) error {
	modules := make([]scaffold.BatchModule, 0, len(d.Modules))
	for _, m := range d.Modules {
		if m.Service != "" && m.Service != d.Name {
			return errors.New("wrong module owner")
		}
		modules = append(modules, scaffold.BatchModule{Name: m.Name, Domain: m.Domain, Fields: m.Fields, Statuses: m.Statuses,
			Singular: string(m.Singular), Plural: string(m.Plural), Files: m.Files, FieldOptions: string(m.Options), ModuleOptions: string(m.Behavior)})
	}
	return scaffold.CreateService(parent, d.Name, d.Database, d.Enterprise, modules)
}
