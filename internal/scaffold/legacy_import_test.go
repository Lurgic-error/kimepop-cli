package scaffold

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Use the original Node upgrade fixtures directly. The importer must only
// write to its Go destination, even when a legacy spec needs conversion.
func TestNodeLegacyImports(t *testing.T) {
	root, err := filepath.Abs("../../tests/fixtures")
	if err != nil {
		t.Fatal(err)
	}
	for _, version := range []string{"3.0.0", "3.1.0", "3.2.0"} {
		t.Run(version, func(t *testing.T) {
			src := filepath.Join(root, "project-"+version)
			startProject(t)
			out := run(t, true, "import-node", src, "--dry-run")
			if _, err := os.Stat("internal/modules/project"); !os.IsNotExist(err) {
				t.Fatal("dry-run wrote to project")
			}
			run(t, true, "import-node", src)
			run(t, true, "doctor")
			docs := read(t, "docs/API.md")
			switch version {
			case "3.0.0":
				for _, want := range []string{"/projects/milestones", "/projects/{projectId}/status", "/projects/milestones/{milestoneId}/status", "references `project`"} {
					if !strings.Contains(docs, want) {
						t.Errorf("missing %s", want)
					}
				}
				if !strings.Contains(out, "backfill") {
					t.Error("missing parent backfill warning")
				}
			case "3.1.0":
				if !strings.Contains(docs, "/invoices/{invoiceId}/status") {
					t.Error("lost status action")
				}
			case "3.2.0":
				if !strings.Contains(docs, "references `client`") || !strings.Contains(out, "ObjectId") {
					t.Error("missing objectId conversion or warning")
				}
			}
			run(t, true, "upgrade", "--allow-dirty")
			if after := read(t, "docs/API.md"); after != docs {
				t.Error("upgrade changed imported semantics")
			}
		})
	}
}

func TestNodeLegacyConversions(t *testing.T) {
	for _, variant := range []string{"old", "narrowed", "authored", "modern"} {
		t.Run(variant, func(t *testing.T) {
			startProject(t)
			module := "../original/src/modules/"
			for _, d := range []string{module + "project/milestone", module + "project/controllers", "../original/.kimepop"} {
				if err := os.MkdirAll(d, 0755); err != nil {
					t.Fatal(err)
				}
			}
			actions := `['find','list','create','update','archive','restore','delete']`
			if variant == "narrowed" {
				actions = `['find','update']`
			}
			if variant == "authored" {
				write(t, module+"project/controllers/changeProjectStatus.js", "// custom controller")
			}
			if variant == "modern" {
				write(t, "../original/.kimepop/state.json", `{"kimepopVersion":"3.1.0"}`)
			}
			raw := `module.exports={name:"project",fields:{name:"string!",primary:"objectId(milestone)",other:"objectId(legacy)"},statuses:["draft","active"],actions:` + actions + `};`
			write(t, module+"project/project.spec.js", raw)
			write(t, module+"project/milestone/milestone.spec.js", `module.exports={name:"milestone",fields:{project:{type:"objectId",required:true,ref:"project"},title:"string!"}};`)
			run(t, true, "import-node", "../original")
			if read(t, module+"project/project.spec.js") != raw {
				t.Error("source changed")
			}
			var s schema.Spec
			if err := loadJSON("internal/modules/project/project.spec.json", &s); err != nil {
				t.Fatal(err)
			}
			if s.Fields["primary"].To != "project/milestone" || s.Fields["other"].Type != "objectId" {
				t.Error("wrong target resolution")
			}
			if strings.Contains(read(t, "docs/API.md"), "/projects/{projectId}/status") != (variant == "old") {
				t.Error("unexpected changeStatus registration")
			}
			run(t, true, "doctor")
		})
	}
}
