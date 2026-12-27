package gui

import (
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"sync"
)

var generationID = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

type generationProgress struct {
	Stage     string `json:"stage"`
	Completed int    `json:"completed"`
	Total     int    `json:"total"`
	Reused    int    `json:"reused"`
	Service   string `json:"service,omitempty"`
}

type generationReceipts struct {
	mu      sync.Mutex
	ids     []string
	entries map[string]generationProgress
}

func (r *generationReceipts) get(id string) (generationProgress, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	value, ok := r.entries[id]
	return value, ok
}

func (r *generationReceipts) update(id string, value generationProgress) {
	if id == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.entries == nil {
		r.entries = make(map[string]generationProgress)
	}
	if _, ok := r.entries[id]; !ok {
		if len(r.ids) >= 64 {
			delete(r.entries, r.ids[0])
			r.ids = r.ids[1:]
		}
		r.ids = append(r.ids, id)
	}
	r.entries[id] = value
}

// Polling never holds the writer lock and cannot open a source or retrieve
// a previous ZIP. Request IDs and project names stay out of logged URLs.
func (r *generationReceipts) status(w http.ResponseWriter, req *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, 1024))
	var lookup map[string]string
	if err != nil || json.Unmarshal(body, &lookup) != nil || len(lookup) != 1 || !generationID.MatchString(lookup["id"]) {
		http.Error(w, "Invalid generation id.", http.StatusBadRequest)
		return
	}
	report, ok := r.get(lookup["id"])
	if !ok {
		http.Error(w, "Unknown generation.", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(report)
}
