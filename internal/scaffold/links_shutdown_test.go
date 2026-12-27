package scaffold

import (
	"strings"
	"testing"
)

func TestLinkShutdownUpgrade(t *testing.T) {
	for _, driver := range []string{"sqlite", "postgres", "mysql", "mongodb"} {
		t.Run(driver, func(t *testing.T) {
			t.Chdir(t.TempDir())
			run(t, true, "new", "shipping", "--db", driver)
			t.Chdir("shipping")
			current := read(t, "main.go")
			before := strings.Replace(current, "\tstopLinks := core.LinkShutdown(handler)\n", "", 1)
			before = strings.Replace(before, "\t\tif err := stopLinks(timeout); err != nil {\n\t\t\tslog.Error(\"Integration shutdown\", \"error\", err)\n\t\t\tos.Exit(1)\n\t\t}\n", "", 1)
			if before == current || strings.Contains(before, "stopLinks") {
				t.Fatal("cannot identify generated drain")
			}
			write(t, "main.go", before)
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, "main.go") != current {
				t.Fatal("missing integration drain after upgrade")
			}
			custom := before + "\n// owned startup\n"
			write(t, "main.go", custom)
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, "main.go") != custom {
				t.Fatal("upgrade replaced authored startup")
			}
		})
	}
}
