package scaffold

import (
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestReservedModuleDirectories(t *testing.T) {
	for _, name := range []string{"vendor", "testdata"} {
		for _, key := range []string{name, "catalog/" + name} {
			if _, err := compile(key, schema.Spec{Name: name}, nil); err == nil || !strings.Contains(err.Error(), name+" is reserved by Go") {
				t.Errorf("expected a reserved name diagnostic for %s, got %v", key, err)
			}
		}
	}
}
