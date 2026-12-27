package gui

import (
	"errors"
	"fmt"
	"strings"
	"testing"
)

func TestGenerationMessage(t *testing.T) {
	const hint = "Check your project settings."
	if got := generationMessage(fmt.Errorf("fixture-path: %w", generationHint(hint))); got != hint {
		t.Fatalf("expected only operator guidance, got %q", got)
	}
	if got := generationMessage(errors.New("fixture-path")); got == "" || strings.Contains(got, "fixture-path") {
		t.Fatal("private host diagnostic exposed or recovery omitted")
	}
}
