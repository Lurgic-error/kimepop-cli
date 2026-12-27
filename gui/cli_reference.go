package gui

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/Lurgic-error/kimepop-cli/internal/scaffold"
)

// The embedded designer only has the Go vocabulary. Serve the CLI's own
// metadata without launching an external executable or reading a project.
func cliReference(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		http.Error(w, "Request too large.", http.StatusRequestEntityTooLarge)
		return
	}
	if err != nil {
		http.Error(w, "Invalid request.", http.StatusBadRequest)
		return
	}
	switch string(bytes.TrimSpace(data)) {
	case `"node"`:
		http.Error(w, "Open this design in the Node.js console to view its CLI reference.", http.StatusUnprocessableEntity)
		return
	case `"go"`:
	default:
		http.Error(w, "Choose Go or Node.js.", http.StatusBadRequest)
		return
	}
	result := map[string]string{"runtime": "go"}
	for key, args := range map[string][]string{
		"version": {"version"}, "fields": {"field-types"}, "schema": {"spec-schema"},
		"bash": {"completion", "bash"}, "zsh": {"completion", "zsh"}, "fish": {"completion", "fish"},
	} {
		var out bytes.Buffer
		if err := scaffold.Run(args, &out); err != nil {
			http.Error(w, "Could not read the CLI reference.", 500)
			return
		}
		if key == "version" {
			var info struct{ Version string }
			if json.Unmarshal(out.Bytes(), &info) != nil || info.Version == "" {
				http.Error(w, "Could not read the Go version.", 500)
				return
			}
			result[key] = info.Version
		} else {
			result[key] = out.String()
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(result)
}
