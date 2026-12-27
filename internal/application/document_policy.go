package application

import (
	"path"
	"slices"
	"strings"
	"time"
)

// DocumentVerifier checks existing immutable evidence locally. It must
// never submit a file or perform remote calls in a write transaction.
type DocumentRef struct{ Module, Record, File, Digest string }
type DocumentVerifier interface {
	Verified(kind string, ref DocumentRef, at time.Time) bool
}

func (a Service) WithDocumentVerifier(v DocumentVerifier) Service {
	a.documents = v
	return a
}

func acceptDocument(m Module, info FileInfo, size int) bool {
	if m.Release == nil || m.Release.Document == nil {
		return true
	}
	p := m.Release.Document
	format := strings.TrimPrefix(strings.ToLower(path.Ext(info.Name)), ".")
	if format == "jpg" {
		format = "jpeg"
	}
	return p.Valid() && size > 0 && size <= p.MaxKiB*1024 && slices.Contains(p.Formats, format) && validFile(info)
}

func (a Service) verifiedDocument(m Module, row Record, now time.Time) bool {
	p := m.Release.Document
	if p == nil {
		return true
	}
	if !p.Valid() {
		return false
	}
	if !p.Scan && !p.Signature {
		return true
	}
	doc, _ := row[m.Release.Field].(Record)
	ref := DocumentRef{Module: m.Key, Record: text(row, m.ID), File: text(doc, "fileId"), Digest: text(doc, "sha256")}
	return a.documents != nil && ref.Module != "" && ref.Record != "" && ref.File != "" && ref.Digest != "" &&
		(!p.Scan || a.documents.Verified("scan", ref, now)) &&
		(!p.Signature || a.documents.Verified("signature", ref, now))
}
