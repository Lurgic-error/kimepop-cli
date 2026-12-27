package migration

import (
	"errors"
	"maps"
	"os"
)

// DocumentCopyRevision binds the native dump to the last canonical revision
// for the current service. A legacy unversioned store cannot be identified by
// its physical container alone.
func (p Project) DocumentCopyRevision() (string, error) {
	invalid := errors.New("use a versioned service with its complete, matching migration revisions")
	if p.Enterprise || (p.Driver != "mysql" && p.Driver != "mongodb") {
		return "", invalid
	}
	root, err := os.OpenRoot(p.Root)
	if err != nil {
		return "", invalid
	}
	defer root.Close()
	history, err := readHistory(root)
	if err != nil || len(history) == 0 {
		return "", invalid
	}
	last := history[len(history)-1]
	current, err := p.documentPlan()
	if err != nil || last.Schema.Project != p.Name || last.Schema.Driver != p.Driver ||
		last.Schema.Enterprise || last.Schema.Statements != nil || !maps.Equal(last.Schema.Fields, current.Fields) {
		return "", invalid
	}
	return last.hash, nil
}
