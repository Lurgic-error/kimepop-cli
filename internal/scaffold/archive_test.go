package scaffold

import (
	"bytes"
	"strings"
	"testing"
)

func TestArchiveCLI(t *testing.T) {
	if !strings.Contains(run(t, true, "--help"), "archive put|verify") {
		t.Fatal("archive command missing")
	}
	var output bytes.Buffer
	t.Setenv("KIMEPOP_ARCHIVE_ORIGIN", "")
	if err := Run([]string{"archive", "put", "absent", "invalid"}, &output); err == nil || strings.Contains(err.Error(), "unknown command") || output.Len() != 0 {
		t.Fatal("invalid archive accepted")
	}
}
