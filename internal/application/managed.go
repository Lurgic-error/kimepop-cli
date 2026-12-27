package application

import (
	"reflect"
	"slices"
	"strings"
)

func fileKey(value any) string {
	if doc, ok := value.(Record); ok {
		return text(doc, "fileId")
	}
	id, _ := value.(string)
	return id
}

func referencesFile(m Module, row Record, id string) bool {
	for k, f := range m.Fields {
		if f.ManagedFile() && fileKey(row[k]) == id {
			return true
		}
	}
	return false
}

func (a Service) checkManaged(tx Tx, m Module, actor, previous, row Record) error {
	for k, f := range m.Fields {
		if !f.ManagedFile() && f.Type != "polymorphicRef" || row[k] == nil || reflect.DeepEqual(previous[k], row[k]) {
			continue
		}
		if f.Type == "polymorphicRef" {
			target, _ := row[k].(Record)
			module, id := text(target, "module"), text(target, "id")
			i := slices.IndexFunc(a.modules, func(candidate Module) bool { return candidate.Key == module })
			if i < 0 || !slices.Contains(f.Targets, module) {
				return forbidden
			}
			parent := a.modules[i]
			req := Request{Module: parent, Actor: actor, Grants: a.grants}
			if !a.canRead(req, "find") || parent.Authorize == nil {
				return forbidden
			}
			record, err := tx.Get(module, id)
			if err != nil && err != ErrNotFound {
				return err
			}
			if err != nil || record["isArchived"] == true || !parent.Authorize(actor, "find", record) {
				return forbidden
			}
			continue
		}
		req := Request{Module: m, Actor: actor, Grants: a.grants}
		if !a.canRead(req, "find") || !a.canRead(req, "listFiles") || previous == nil || !m.Authorize(actor, "find", previous) || !m.Authorize(actor, "listFiles", previous) {
			return forbidden
		}
		files, err := fileStore(tx)
		if err != nil {
			return err
		}
		list, err := files.ListFiles(m.Key, text(row, m.ID))
		if err != nil {
			return err
		}
		key := fileKey(row[k])
		i := slices.IndexFunc(list, func(info FileInfo) bool { return info.ID == key })
		if i < 0 || !acceptDocument(m, list[i], list[i].Size) || f.Type == "image" && !strings.HasPrefix(list[i].Type, "image/") || f.Type == "document" && list[i].SHA256 != text(row[k].(Record), "sha256") {
			return rule("Invalid file reference")
		}
	}
	return nil
}

// A polymorphic edge is keyed by both module and record ID. Do not expose
// referencing record data or counts to the owner of the target.
func guardPolymorphic(tx Reader, source Module, target, id string) error {
	for key, f := range source.Fields {
		if f.Type != "polymorphicRef" || !slices.Contains(f.Targets, target) {
			continue
		}
		linked := false
		err := tx.Visit(source.Key, Query{}, func(row Record) bool {
			edge, _ := row[key].(Record)
			linked = text(edge, "module") == target && text(edge, "id") == id
			return !linked
		})
		if err != nil {
			return err
		}
		if linked {
			return rule("A related record must be unlinked first")
		}
	}
	return nil
}
