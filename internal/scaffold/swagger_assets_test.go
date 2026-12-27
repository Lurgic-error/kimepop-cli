package scaffold

import (
	"os"
	"testing"
)

func TestSwaggerExplorerUpgrade(t *testing.T) {
	startProject(t)
	const file = "internal/core/swagger_style.go"
	initial := read(t, file)
	mustContain(t, initial, "swaggerStyle", "swaggerInteractions", "explorerStyle", "explorerScript")
	const previous = "package core\n\nconst swaggerStyle = \"legacy\"\n"
	if err := os.WriteFile(file, []byte(previous), 0644); err != nil {
		t.Fatal(err)
	}
	run(t, true, "upgrade", "--allow-dirty", "--dry-run")
	if read(t, file) != previous {
		t.Fatal("preview changed the installed API explorer")
	}
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, file) != initial {
		t.Fatal("upgrade did not refresh the local scripts and styles")
	}
}

func TestPortalChoiceBuildContext(t *testing.T) {
	startProject(t)
	const old = "*\n!go.mod\n!go.sum\n!main.go\n!internal/\n!internal/**/*.go\n!internal/core/portal/app.js\n!internal/core/portal/app.css\n!internal/core/portal/index.html\n"
	if err := os.WriteFile(".dockerignore", []byte(old), 0644); err != nil {
		t.Fatal(err)
	}
	run(t, true, "upgrade", "--allow-dirty", "--dry-run")
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, ".dockerignore") != old {
		t.Fatal("upgrade overwrote authored build inputs")
	}
	mustContain(t, read(t, "internal/core/portal_choices.go"), "portalChoiceStyle", "portalChoiceScript")
	for _, name := range []string{"choices.css", "choices.mjs"} {
		if _, err := os.Stat("internal/core/portal/" + name); !os.IsNotExist(err) {
			t.Fatal("portal asset outside the existing build context", name)
		}
	}
}
