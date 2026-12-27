package core

import (
	"bytes"
	"errors"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestUnexpectedErrorsAreRedacted(t *testing.T) {
	var logs bytes.Buffer
	prev := slog.Default()
	defer slog.SetDefault(prev)
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	w := httptest.NewRecorder()
	fail(w, errors.New("sensitive-repository-detail"))
	if w.Code != 500 || !strings.Contains(logs.String(), "request failed") {
		t.Error("missing failure signal")
	}
	if strings.Contains(logs.String()+w.Body.String(), "sensitive-repository-detail") {
		t.Error("repository details escaped into logs or response")
	}
}
