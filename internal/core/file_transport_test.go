package core

import (
	"bytes"
	"encoding/csv"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestUploadByteLimitAndSinglePart(t *testing.T) {
	multipartRequest := func(key string, count, n int) *http.Request {
		t.Helper()
		var buf bytes.Buffer
		w := multipart.NewWriter(&buf)
		for i := 0; i < count; i++ {
			part, err := w.CreateFormFile(key, "request.txt")
			if err != nil {
				t.Fatal(err)
			}
			if _, err = part.Write(bytes.Repeat([]byte("a"), n)); err != nil {
				t.Fatal(err)
			}
		}
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/files", &buf)
		r.Header.Set("Content-Type", w.FormDataContentType())
		return r
	}
	for _, n := range []int{8, app.MaxFileBytes} {
		file, err := upload(multipartRequest("file", 1, n))
		if err != nil || file.Info.Name != "request.txt" || file.Info.Type != "text/plain" || !bytes.Equal(file.Body, bytes.Repeat([]byte("a"), n)) {
			t.Fatalf("valid upload changed at %d bytes: %v", n, err)
		}
	}
	for _, r := range []*http.Request{httptest.NewRequest("POST", "/files", nil), multipartRequest("file", 0, 0), multipartRequest("note", 1, 4), multipartRequest("file", 2, 4)} {
		if f, err := upload(r); err == nil || len(f.Body) != 0 {
			t.Fatal("invalid upload accepted")
		}
	}
	var p app.Problem
	if _, err := upload(multipartRequest("file", 1, app.MaxFileBytes+1)); !errors.As(err, &p) || p.Code != "PAYLOAD_TOO_LARGE" {
		t.Fatalf("expected explicit size error: %v", err)
	}
}

func TestExportModesHonorProjectionAndCursor(t *testing.T) {
	var m Module
	m.ID, m.Entity = "ref", "entry"
	m.ExportFields = []string{"label", "count", "note"}
	rows := []Record{{"ref": "A", "label": "\u200b =1", "count": -2, "private": "hidden"}, {"ref": "B", "label": "quoted, text", "note": "\tvalue"}}
	expected := [][]string{{"ref", "label", "count", "note"}, {"A", "'\u200b =1", "-2", ""}, {"B", "quoted, text", "", "'\tvalue"}}
	for _, stream := range []bool{false, true} {
		w := httptest.NewRecorder()
		exportCSV(w, m, rows, Record{"hasNext": true, "next": "page-2"}, stream)
		h := w.Result().Header
		got, err := csv.NewReader(w.Body).ReadAll()
		if err != nil || !reflect.DeepEqual(got, expected) {
			t.Fatalf("csv rows %v: %v", got, err)
		}
		if h.Get("X-Export-Next") != "page-2" || h.Get("X-Has-Next") != "true" || h.Get("Content-Disposition") != "attachment; filename=entry.csv" || h.Get("Vary") != "Prefer" || h.Get("Content-Security-Policy") == "" {
			t.Fatal("missing paging or attachment headers")
		}
		if (h.Get("Preference-Applied") == "respond-stream") != stream || w.Flushed != stream || (h.Get("Content-Length") == "") != stream {
			t.Fatal("response mode mismatch")
		}
	}
}

type partialTransfer struct{ err error }

func (p partialTransfer) Write(b []byte) (int, error) { return len(b) / 2, p.err }
func TestTransferCountsOnlyAcceptedBytes(t *testing.T) {
	body := bytes.Repeat([]byte("b"), (64<<10)+17)
	for _, err := range []error{nil, io.ErrClosedPipe} {
		n, ok := writeChunks(partialTransfer{err}, body, func() bool { return true })
		if n != 32<<10 || ok {
			t.Fatalf("short write counted as %d, completed %t", n, ok)
		}
	}
	w := httptest.NewRecorder()
	checks := 0
	n, ok := writeChunks(w, body, func() bool { checks++; return true })
	if !ok || n != len(body) || !bytes.Equal(w.Body.Bytes(), body) || !w.Flushed || checks != 2 {
		t.Fatal("transfer did not recheck each chunk")
	}
}

func TestAttachmentLifecycleInSQLite(t *testing.T) {
	var m Module
	m.Key, m.ID, m.Prefix = "order", "orderId", "ORDER"
	m.Fields = map[string]schema.Field{"code": {Type: "string"}}
	m.Validate = func(Record) error { return nil }
	m.Authorize = func(actor Record, _ string, _ Record) bool { return actor["userId"] == "owner" }
	m.Files = true
	m.Routes = []schema.Route{{Action: "find", Permission: "order:read"}}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	svc := app.New(db, []Module{m}, Auth{})
	actor := Record{"userId": "owner"}
	data, _, err := svc.Execute(t.Context(), app.Request{Module: m, Actor: actor, Route: schema.Route{Action: "create", Event: "ORDER_CREATED"}, Items: []Record{{"code": "order-1"}}})
	if err != nil {
		t.Fatal(err)
	}
	id := data.(Record)[m.ID].(string)
	req := app.Request{Module: m, Actor: actor, ID: id, Grants: []string{"order:files"}}
	run := func(action string, wantOK bool) any {
		t.Helper()
		req.Route = schema.Route{Action: action, Permission: "order:files", Event: "ORDER_FILE"}
		result, _, err := svc.Execute(t.Context(), req)
		if (err == nil) != wantOK {
			t.Fatalf("%s success %t, expected %t: %v", action, err == nil, wantOK, err)
		}
		return result
	}
	req.Attachment = app.Attachment{Info: app.FileInfo{Name: "request.txt", Type: "text/plain"}, Body: []byte("new version")}
	run("uploadFile", false)
	req.Grants = append(req.Grants, "order:read")
	for _, name := range []string{" request.txt", "folder/request.txt", "other.pdf", "empty\n.txt", ".private.txt", "unlisted.dat"} {
		req.Attachment.Info.Name = name
		run("uploadFile", false)
	}
	req.Attachment.Info.Name = "request.txt"
	saved := run("uploadFile", true).(app.FileInfo)
	if saved.ID == "" || saved.Size != len(req.Attachment.Body) || saved.SHA256 == "" {
		t.Fatal("incomplete file metadata")
	}
	if list := run("listFiles", true).([]app.FileInfo); len(list) != 1 || list[0] != saved {
		t.Fatal("list did not match the single authorized upload")
	}
	req.Attachment = app.Attachment{Info: app.FileInfo{ID: saved.ID}}
	if got := run("downloadFile", true).(app.Attachment); got.Info != saved || string(got.Body) != "new version" {
		t.Fatal("download did not match")
	}
	req.ID = "different"
	run("downloadFile", false)
	req.ID = id
	run("deleteFile", false)
	req.Items = []Record{{"reason": "  "}}
	run("deleteFile", false)
	run("downloadFile", true)
	req.Items = []Record{{"reason": "duplicate"}}
	run("deleteFile", true)
	run("downloadFile", false)
	if len(run("listFiles", true).([]app.FileInfo)) != 0 {
		t.Fatal("deleted file is still visible")
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM kp_audit").Scan(&count); err != nil || count != 7 {
		t.Fatalf("expected 7 committed audits, got %d (%v)", count, err)
	}
}
