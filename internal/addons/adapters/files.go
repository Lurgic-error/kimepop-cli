package adapters

import (
	"cmp"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

// The same capability-bearing transaction used by the managed MySQL and
// MongoDB engines owns both parts of an attachment. Metadata has its own
// bucket so listing 20 files never requires loading 160 MiB of file data.
var _ app.FileRepository = numberTransaction{}

func (t numberTransaction) PutFile(module, parent string, info app.FileInfo, body []byte) error {
	if !validNumberKey(module, parent, info.ID) || len(body) == 0 || len(body) > app.MaxFileBytes {
		return app.ErrConflict
	}
	if _, err := t.Get(module, parent); err != nil {
		return err
	}
	hash := fmt.Sprintf("%x", sha256.Sum256(body))
	if info.SHA256 == "" {
		info.Size, info.SHA256 = len(body), hash
	}
	if info.Size != len(body) || info.SHA256 != hash {
		return app.ErrConflict
	}
	meta, err := json.Marshal(info)
	if err != nil {
		return err
	}
	if err = t.change(key("file-info", t.scope, module, parent), document{info.ID, 1, string(meta)}, 0, false); err != nil {
		return err
	}
	// A JSON byte slice is base64, fitting even the largest supported
	// attachment within the BSON limit and default MySQL 8.4 packet size.
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	return t.change(key("file-body", t.scope, module, parent), document{info.ID, 1, string(data)}, 0, false)
}

func (t numberTransaction) fileInfo(module, parent, id string) ([]app.FileInfo, error) {
	if !validNumberKey(module, parent) {
		return nil, app.ErrNotFound
	}
	docs, err := t.scan(key("file-info", t.scope, module, parent), id)
	if err != nil {
		return nil, err
	}
	result := make([]app.FileInfo, 0, len(docs))
	for _, doc := range docs {
		var info app.FileInfo
		if doc.Revision != 1 || json.Unmarshal([]byte(doc.Payload), &info) != nil ||
			info.ID != doc.ID || info.Size <= 0 || info.Size > app.MaxFileBytes || len(info.SHA256) != 64 {
			return nil, errUnsupported
		}
		result = append(result, info)
	}
	slices.SortFunc(result, func(a, b app.FileInfo) int { return cmp.Compare(a.ID, b.ID) })
	return result, nil
}

func (t numberTransaction) ListFiles(module, parent string) ([]app.FileInfo, error) {
	return t.fileInfo(module, parent, "")
}

func (t numberTransaction) GetFile(module, parent, id string) (app.FileInfo, []byte, error) {
	var zero app.FileInfo
	if !validNumberKey(id) {
		return zero, nil, app.ErrNotFound
	}
	rows, err := t.fileInfo(module, parent, id)
	if err != nil {
		return zero, nil, err
	}
	if len(rows) == 0 {
		return zero, nil, app.ErrNotFound
	}
	docs, err := t.scan(key("file-body", t.scope, module, parent), id)
	if err != nil {
		return zero, nil, err
	}
	var body []byte
	encoded := 4*((rows[0].Size+2)/3) + 2 // base64 with JSON quotes
	if len(rows) != 1 || len(docs) != 1 || docs[0].Revision != 1 || len(docs[0].Payload) != encoded ||
		json.Unmarshal([]byte(docs[0].Payload), &body) != nil || len(body) != rows[0].Size ||
		fmt.Sprintf("%x", sha256.Sum256(body)) != rows[0].SHA256 {
		return zero, nil, errUnsupported
	}
	return rows[0], body, nil
}

func (t numberTransaction) DeleteFile(module, parent, id string) error {
	if !validNumberKey(module, parent, id) {
		return app.ErrNotFound
	}
	for _, part := range []string{"file-info", "file-body"} {
		if err := t.change(key(part, t.scope, module, parent), document{ID: id}, 1, true); err != nil {
			return err
		}
	}
	return nil
}

// A stale or rejected parent delete cannot cascade. Archiving keeps all
// attachments. Physical removal and cleanup share one database transaction.
func (t numberTransaction) Delete(module, parent string, revision int) error {
	if err := t.transaction.Delete(module, parent, revision); err != nil {
		return err
	}
	rows, err := t.ListFiles(module, parent)
	if err != nil {
		return err
	}
	for _, row := range rows {
		if err = t.DeleteFile(module, parent, row.ID); err != nil {
			return err
		}
	}
	return nil
}
