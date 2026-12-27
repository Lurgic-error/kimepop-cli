package scaffold

import (
	"os"
	"strings"
	"testing"
)

func TestSwaggerStyleSurvivesUpgrade(t *testing.T) {
	startProject(t)
	const name = "internal/core/swagger_style.go"
	initial := read(t, name)
	mustContain(t, initial, ".swagger-ui", ".parameters-col_description")
	if strings.Contains(initial, "github.com/Lurgic-error/kimepop-cli") || strings.Contains(initial, "templates/project") {
		t.Fatal("the generated service depends on the generator's source tree")
	}
	// An older generated service does not yet have the shared stylesheet.
	if err := os.Remove(name); err != nil {
		t.Fatal(err)
	}
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, name) != initial {
		t.Fatal("upgrade did not install the same offline stylesheet as a new service")
	}
}
