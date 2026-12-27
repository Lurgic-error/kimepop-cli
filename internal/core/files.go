package core

import (
	"bytes"
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
)

func uploadParentVersion(r *http.Request) (uint64, error) {
	values := r.Header.Values("X-Kimepop-Parent-Version")
	if len(values) == 0 {
		return 0, nil
	}
	// Keep revisions exactly representable in both Go and JavaScript.
	version, err := strconv.ParseUint(values[0], 10, 53)
	if len(values) != 1 || err != nil || version == 0 || strconv.FormatUint(version, 10) != values[0] {
		return 0, bad("Expected one positive safe integer in X-Kimepop-Parent-Version")
	}
	return version, nil
}

func upload(r *http.Request) (app.Attachment, error) {
	var f app.Attachment
	invalid := bad("Expected one multipart file named file")
	large := app.Problem{Code: "PAYLOAD_TOO_LARGE", Message: "File exceeds 8 MiB"}
	reader, err := r.MultipartReader()
	if err != nil {
		return f, invalid
	}
	part, err := reader.NextRawPart()
	if err != nil || part.FormName() != "file" || part.Header.Get("Content-Transfer-Encoding") != "" {
		return f, invalid
	}
	// Part.FileName silently discards path components. Validate the original.
	_, params, err := mime.ParseMediaType(part.Header.Get("Content-Disposition"))
	if err != nil {
		return f, invalid
	}
	body, err := io.ReadAll(io.LimitReader(part, app.MaxFileBytes+1))
	var limit *http.MaxBytesError
	if len(body) > app.MaxFileBytes || errors.As(err, &limit) {
		return f, large
	}
	if err != nil {
		return f, invalid
	}
	if _, err = reader.NextRawPart(); err != io.EOF {
		return f, invalid
	}
	f.Info.Name = params["filename"]
	f.Info.Type, _, _ = mime.ParseMediaType(http.DetectContentType(body))
	f.Body = body
	return f, nil
}

func download(w http.ResponseWriter, media, name string, data []byte) {
	h := w.Header()
	h.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	h.Set("Content-Type", media)
	h.Set("Content-Length", strconv.Itoa(len(data)))
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

// Transfer is bounded even when the transport buffers writes. Count bytes
// accepted by the writer, never infer client receipt from a successful write.
func writeChunks(w io.Writer, data []byte, allowed func() bool) (int, bool) {
	written := 0
	for written < len(data) {
		if !allowed() {
			return written, false
		}
		end := min(written+(64<<10), len(data))
		n, err := w.Write(data[written:end])
		written += n
		if err != nil || written != end {
			return written, false
		}
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
	}
	return written, true
}

func (a api) controlledDownload(w http.ResponseWriter, r *http.Request, req app.Request) {
	f := req.Attachment
	version := 0
	written, ok := writeChunks(w, f.Body, func() bool {
		current, err := actorFor(a.auth, r, req.Route.Permission)
		if err != nil || current.actor["userId"] != req.Actor["userId"] {
			return false
		}
		check := req
		check.Actor, check.Grants = current.actor, current.grants
		v, err := a.service.CheckRelease(r.Context(), check, version)
		if err != nil {
			return false
		}
		if version == 0 {
			version = v
			h := w.Header()
			h.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": f.Info.Name}))
			h.Set("Content-Type", "application/octet-stream")
			h.Set("Content-Length", strconv.Itoa(len(f.Body)))
			h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
			h.Set("Cache-Control", "private, no-store")
			h.Set("Accept-Ranges", "none")
		}
		return true
	})
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
	defer cancel()
	if err := a.service.RecordTransfer(ctx, req, version, written, len(f.Body), ok); err != nil {
		if version == 0 {
			fail(w, err)
			return
		}
		panic(http.ErrAbortHandler)
	}
	if version == 0 {
		fail(w, forbidden)
	}
}

func csvValue(v any) string {
	if v == nil {
		return ""
	}
	s, ok := v.(string)
	if !ok {
		return fmt.Sprint(v)
	}
	// Spreadsheet programs may ignore leading whitespace and control characters.
	clean := strings.TrimLeftFunc(s, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) || unicode.Is(unicode.Cf, r) })
	if len(clean) > 0 && strings.ContainsRune("=+-@", rune(clean[0])) || len(s) > 0 && strings.ContainsRune("\t\r\n", rune(s[0])) {
		return "'" + s
	}
	return s
}

func exportCSV(w http.ResponseWriter, m Module, rows []Record, meta Record, stream bool) {
	if next, ok := meta["next"].(string); ok {
		w.Header().Set("X-Export-Next", next)
	}
	h := w.Header()
	h.Add("Vary", "Prefer")
	h.Set("X-Has-Next", fmt.Sprint(meta["hasNext"]))
	var buf bytes.Buffer
	var dst io.Writer = &buf
	if stream {
		h.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": m.Entity + ".csv"}))
		h.Set("Content-Type", "text/csv; charset=utf-8")
		h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
		h.Set("Preference-Applied", "respond-stream")
		dst = w
	}
	writer := csv.NewWriter(dst)
	columns := append([]string{m.ID}, m.ExportFields...)
	_ = writer.Write(columns)
	if stream {
		writer.Flush()
		_ = http.NewResponseController(w).Flush()
	}
	values := make([]string, len(columns))
	for _, row := range rows {
		for i, k := range columns {
			values[i] = csvValue(row[k])
		}
		_ = writer.Write(values)
	}
	writer.Flush()
	if stream {
		return
	}
	download(w, "text/csv; charset=utf-8", m.Entity+".csv", buf.Bytes())
}
