package application

import (
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"path"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type FileInfo struct {
	ID        string `json:"fileId"`
	Name      string `json:"name"`
	Type      string `json:"contentType"`
	Size      int    `json:"size"`
	SHA256    string `json:"sha256"`
	CreatedAt string `json:"createdAt"`
}

// FileRepository is an optional capability of a transaction. All keys are
// relative to the current service, module and parent record.
type FileRepository interface {
	PutFile(module, parent string, info FileInfo, body []byte) error
	ListFiles(module, parent string) ([]FileInfo, error)
	GetFile(module, parent, id string) (FileInfo, []byte, error)
	DeleteFile(module, parent, id string) error
}

const MaxFileBytes = 8 << 20

type Attachment struct {
	Info FileInfo
	Body []byte
}

func (a Service) canRead(req Request, resource string) bool {
	for _, r := range req.Module.Routes {
		if r.Action == resource && !r.Bulk {
			return a.auth.Allows(req.Actor, req.Grants, r.Permission)
		}
	}
	return false
}

// CanReadParent rejects unauthorized uploads before multipart decoding.
func (a Service) CanReadParent(m Module, actor Record, grants []string) bool {
	return a.canRead(Request{Module: m, Actor: actor, Grants: grants}, "find")
}

func (a Service) file(tx Tx, req Request) (any, error) {
	m, id, action := req.Module, req.ID, req.Route.Action
	if !a.canRead(req, "find") || m.Authorize == nil {
		return nil, forbidden
	}
	parent, err := tx.Get(m.Key, id)
	if err != nil {
		return nil, err
	}
	if parent["isArchived"] == true {
		return nil, ErrNotFound
	}
	if !m.Authorize(req.Actor, "find", parent) || !m.Authorize(req.Actor, action, parent) {
		return nil, forbidden
	}
	mutation := action == "uploadFile" || action == "deleteFile"
	if p := m.Release; p != nil {
		if mutation && (action == "deleteFile" || parent["status"] == p.Approval || parent["status"] == p.Granted) {
			return nil, forbidden
		}
		if action == "downloadFile" && (documentHeld(tx, m.Key, id) || !releaseAllowed(req, parent, time.Now().UTC())) {
			return nil, forbidden
		}
	}
	if mutation && parent["status"] == "published" {
		return nil, rule("Unpublish before changing attachments")
	}
	version := revision(parent["version"])
	if action == "uploadFile" && req.UploadParentVersion != 0 && req.UploadParentVersion != uint64(version) {
		return nil, ErrConflict
	}
	files, err := fileStore(tx)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	e := Event{Actor: req.Actor, Module: m.Key, ID: id, Version: version, EventName: req.Route.Event, OccurredAt: now, Metadata: Record{}}
	data, err := transfer(files, req, parent, &e, a.auth.Authority != nil)
	if err != nil {
		return nil, err
	}
	if mutation {
		if e.Version == 0 {
			return nil, ErrConflict
		}
		e.Version++
		parent["version"], parent["lastModifiedAt"], parent["lastModifiedBy"] = e.Version, now, req.Actor
		if err := tx.Save(m.Key, id, e.Version, parent); err != nil {
			return nil, err
		}
	}
	if m.Release != nil && action == "downloadFile" {
		e.EventName = m.Prefix + "_TRANSFER_STARTED"
		e.Metadata["sha256"] = data.(Attachment).Info.SHA256
		doc, _ := parent[m.Release.Field].(Record)
		if !acceptDocument(m, data.(Attachment).Info, len(data.(Attachment).Body)) || !a.verifiedDocument(m, parent, time.Now().UTC()) || text(doc, "sha256") != data.(Attachment).Info.SHA256 {
			return nil, forbidden
		}
	}
	return data, tx.Audit(e)
}

func fileStore(tx Tx) (FileRepository, error) {
	unit, ok := tx.(*eventTransaction)
	if !ok {
		return nil, errors.New("missing transaction")
	}
	files, ok := unit.Tx.(FileRepository)
	if !ok {
		return nil, errors.New("repository does not support files")
	}
	return files, nil
}
func transfer(files FileRepository, req Request, parent Record, e *Event, enterprise bool) (any, error) {
	m, id, action, now := req.Module, req.ID, req.Route.Action, e.OccurredAt
	var data any
	switch action {
	case "uploadFile":
		f := req.Attachment
		if len(f.Body) == 0 || len(f.Body) > MaxFileBytes || !validFile(f.Info) {
			return nil, bad("Unsupported file name, type or size")
		}
		if !acceptDocument(m, f.Info, len(f.Body)) {
			return nil, bad("Check the document format and size limit")
		}
		rows, err := files.ListFiles(m.Key, id)
		if err != nil {
			return nil, err
		}
		if len(rows) >= 20 {
			return nil, rule("File limit reached")
		}
		info := FileInfo{ID: rand.Text(), Name: f.Info.Name, Type: f.Info.Type, Size: len(f.Body), SHA256: checksum(f.Body), CreatedAt: now}
		if err = files.PutFile(m.Key, id, info, f.Body); err != nil {
			return nil, err
		}
		e.Metadata["fileId"] = info.ID
		if m.Release != nil {
			e.Metadata["sha256"] = info.SHA256
			e.Metadata["bytes"] = info.Size
			e.Metadata["documentVersion"] = len(rows) + 1
			if p := m.Release.Document; p != nil && p.Classification != "" {
				e.Metadata["classification"] = p.Classification
			}
		}
		data = info
	case "listFiles":
		rows, err := files.ListFiles(m.Key, id)
		if err != nil {
			return nil, err
		}
		e.Metadata["count"] = len(rows)
		data = rows
	case "downloadFile", "deleteFile":
		key := req.Attachment.Info.ID
		e.Metadata["fileId"] = key
		if action == "deleteFile" {
			if len(req.Items) != 1 || len(req.Items[0]) != 1 {
				return nil, bad("Expected a deletion reason")
			}
			e.Reason = strings.TrimSpace(text(req.Items[0], "reason"))
			if e.Reason == "" || len(e.Reason) > 500 {
				return nil, bad("Expected a deletion reason of up to 500 bytes")
			}
			if enterprise && !independentReviewer(req.Actor, parent) {
				return nil, forbidden
			}
		}
		info, body, err := files.GetFile(m.Key, id, key)
		if err != nil {
			return nil, err
		}
		if action == "deleteFile" {
			if referencesFile(m, parent, key) {
				return nil, rule("Unlink the file first")
			}
			if err := files.DeleteFile(m.Key, id, key); err != nil {
				return nil, err
			}
			data = Record{"deleted": true}
		} else {
			if info.ID != key || info.Size != len(body) || info.SHA256 != checksum(body) || !validFile(info) {
				return nil, errors.New("file integrity error")
			}
			data = Attachment{info, body}
		}
	default:
		return nil, forbidden
	}
	return data, nil
}

func checksum(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
func validFile(f FileInfo) bool {
	name := f.Name
	if len(name) > 180 || strings.TrimSpace(name) != name || strings.HasPrefix(name, ".") || strings.ContainsAny(name, "/\\:") || !utf8.ValidString(name) {
		return false
	}
	for _, r := range name {
		if !unicode.IsPrint(r) {
			return false
		}
	}
	switch strings.ToLower(path.Ext(name)) {
	case ".txt", ".csv":
		return f.Type == "text/plain"
	case ".pdf":
		return f.Type == "application/pdf"
	case ".png":
		return f.Type == "image/png"
	case ".jpg", ".jpeg":
		return f.Type == "image/jpeg"
	}
	return false
}

// Apply export authorization before pagination. Hidden records must not
// influence page boundaries or reveal themselves in counts.
func (a Service) export(tx Tx, req Request) (any, Record, error) {
	m := req.Module
	if !a.canRead(req, "list") || m.Authorize == nil {
		return nil, nil, forbidden
	}
	req.Module.Authorize = func(actor Record, _ string, row Record) bool {
		return m.Authorize(actor, "find", row) && m.Authorize(actor, "export", row)
	}
	req.Route.Action = "list"
	req.OmitTotal = true
	rows, meta, err := read(tx, req)
	if err != nil {
		return nil, nil, err
	}
	result := rows.([]Record)
	for i, row := range result {
		filtered := Record{m.ID: row[m.ID]}
		for _, k := range m.ExportFields {
			filtered[k] = row[k]
		}
		result[i] = filtered
	}
	if req.ExportAfter != "" && len(result) > 0 && meta["hasNext"] == true {
		meta["next"] = result[len(result)-1][m.ID]
	}
	err = tx.Audit(Event{Module: m.Key, Actor: req.Actor, EventName: req.Route.Event, OccurredAt: time.Now().UTC().Format(time.RFC3339Nano), Metadata: Record{"count": len(result)}})
	return result, meta, err
}
