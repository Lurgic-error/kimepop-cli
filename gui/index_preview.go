package gui

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"regexp"
	"strings"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

// This protocol cannot carry SQL, credentials, files or table identifiers.
// It describes one candidate only. Migration review remains authoritative.
const indexLimit = 8192

var indexField = regexp.MustCompile("^[A-Za-z][A-Za-z0-9_]{0,62}$")
var errInvalidCandidate = errors.New("choose one module and up to eight distinct index columns")

type indexRequest struct {
	Runtime  string `json:"runtime"`
	Database string `json:"database"`
	Name     string `json:"name"`
	Module   string `json:"module"`
	Columns  []struct {
		Field     string `json:"field"`
		Direction int    `json:"direction"`
	} `json:"columns"`
	Unique *bool `json:"unique"`
}
type indexOutput struct {
	SQL        string `json:"sql"`
	SourceOnly bool   `json:"sourceOnly"`
}

func parseCandidate(raw []byte) (indexRequest, error) {
	var d indexRequest
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if len(raw) > indexLimit || decoder.Decode(&d) != nil || decoder.Decode(new(any)) != io.EOF ||
		(d.Runtime != "go" && d.Runtime != "node") || (d.Database != "postgres" && d.Database != "sqlite" && d.Database != "mysql") ||
		!project.MatchString(d.Name) || !moduleName.MatchString(d.Module) || d.Unique == nil ||
		len(d.Columns) == 0 || len(d.Columns) > 8 {
		return d, errInvalidCandidate
	}
	seen := map[string]bool{}
	for _, col := range d.Columns {
		if !indexField.MatchString(col.Field) || seen[col.Field] || (col.Direction != 1 && col.Direction != -1) {
			return d, errInvalidCandidate
		}
		seen[col.Field] = true
	}
	return d, nil
}

// Use the storage compiler with an isolated, in-memory declaration. The
// ordered schema decoder retains source order, including descending keys.
func nativeIndex(ctx context.Context, d indexRequest) (indexOutput, error) {
	if d.Runtime != "go" || (d.Database != "postgres" && d.Database != "sqlite") {
		return indexOutput{}, errInvalidCandidate
	}
	parts := make([]string, 0, len(d.Columns))
	for _, col := range d.Columns {
		parts = append(parts, fmt.Sprintf("%q:%d", col.Field, col.Direction))
	}
	var candidate schema.Index
	if json.Unmarshal([]byte("{\"fields\":{"+strings.Join(parts, ",")+"}}"), &candidate) != nil {
		return indexOutput{}, errInvalidCandidate
	}
	candidate.Options.Unique = *d.Unique
	m := app.Module{Module: schema.Module{Key: d.Module}}
	before, err := store.SchemaSQL(ctx, []app.Module{m}, d.Database == "postgres", false)
	if err != nil {
		return indexOutput{}, err
	}
	m.Indexes = []schema.Index{candidate}
	after, err := store.SchemaSQL(ctx, []app.Module{m}, d.Database == "postgres", false)
	if err != nil {
		return indexOutput{}, err
	}
	seen := map[string]int{}
	for _, s := range before {
		seen[s]++
	}
	var result indexOutput
	for _, s := range after {
		if seen[s] > 0 {
			seen[s]--
			continue
		}
		if result.SQL != "" || !strings.HasPrefix(s, "CREATE ") || !strings.Contains(s, "INDEX IF NOT EXISTS kp_") {
			return indexOutput{}, errInvalidCandidate
		}
		result = indexOutput{SQL: s, SourceOnly: true}
	}
	if !result.SourceOnly {
		return indexOutput{}, errInvalidCandidate
	}
	return result, nil
}

// PreviewIndex is the matching console's stdin-only native worker.
func PreviewIndex(in io.Reader, out io.Writer) error {
	raw, err := io.ReadAll(io.LimitReader(in, indexLimit+1))
	if err != nil {
		return errInvalidCandidate
	}
	d, err := parseCandidate(raw)
	if err != nil {
		return err
	}
	result, err := nativeIndex(context.Background(), d)
	if err != nil {
		return err
	}
	return json.NewEncoder(out).Encode(result)
}

func previewIndex(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, indexLimit))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		http.Error(w, "Request too large.", http.StatusRequestEntityTooLarge)
		return
	}
	d, invalid := parseCandidate(raw)
	if err != nil || invalid != nil {
		http.Error(w, "Invalid index declaration.", http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	var result indexOutput
	if d.Runtime == "go" && d.Database != "mysql" {
		result, err = nativeIndex(ctx, d)
	} else {
		// Document-index installation and preview use the same Node adapter.
		node, script := installedConsole()
		if node == "" {
			http.Error(w, "Install the matching Kimepop console to preview this adapter.", http.StatusUnprocessableEntity)
			return
		}
		child := exec.CommandContext(ctx, node, script, "preview-index")
		child.Stdin = bytes.NewReader(raw)
		var response []byte
		response, err = child.Output()
		if err == nil {
			err = json.Unmarshal(response, &result)
		}
	}
	if err != nil || result.SQL == "" || !result.SourceOnly {
		http.Error(w, "Cannot preview this index. Check the active adapter.", http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}
