package scaffold

import (
	"os"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestDocumentEndpointOptions(t *testing.T) {
	const filename = "internal/modules/asset/asset.spec.json"
	const fields = "label:string!,notes:text,entered:timestamp"
	var expected string
	for _, via := range []string{"CLI", "designer"} {
		t.Run(via, func(t *testing.T) {
			startProject(t)
			options := []string{"--publication", "--files", "--unarchive", "--export", "entered,label"}
			if via == "designer" {
				options = []string{"--module-options", `{"exportFields":["entered","label"],"publication":true,"unarchive":true,"files":true}`}
			}
			run(t, true, append([]string{"m", "asset", "-f", fields}, options...)...)
			spec := read(t, filename)
			if via == "CLI" {
				expected = spec
			} else if expected != "" && spec != expected {
				t.Fatal("designer changed the effective specification")
			}
			run(t, true, "g")
			paths := property(t, document(t), "paths")
			upload := property(t, paths, assetRoot+"/{assetId}/files", "post")
			hasVersion := false
			for _, raw := range upload["parameters"].([]any) {
				param := raw.(object)
				if param["name"] == "X-Kimepop-Parent-Version" && param["in"] == "header" && param["required"] != true {
					hasVersion = true
				}
			}
			if !hasVersion {
				t.Fatal("missing optional version header for uploads")
			}
			for _, status := range []string{"400", "409"} {
				property(t, upload, "responses", status)
			}
			for route, grant := range map[string]string{"publish": "publish", "unpublish": "unpublish", "unarchive": "restore"} {
				op := property(t, paths, assetRoot+"/{assetId}/"+route, "patch")
				if op["x-permission"] != "asset:"+grant {
					t.Errorf("%s requires %v", route, op["x-permission"])
				}
			}
			if property(t, paths, assetRoot+"/export", "get")["x-permission"] != "asset:export" ||
				property(t, paths, assetRoot+"/{assetId}/files", "post")["x-permission"] != "asset:uploadFile" {
				t.Fatal("incorrect file or CSV permission")
			}
		})
	}
}

func TestDocumentOptionsRejectAmbiguousAndPrivateInputs(t *testing.T) {
	startProject(t)
	for _, raw := range []string{
		`{"unarchive":null}`, `{"publication":false}`, `{"files":"yes"}`,
		`{"exportFields":null}`, `{"exportFields":[]}`, `{"exportFields":["code","code"]}`,
		`{"exportFields":["missing"]}`, `{"actions":["find"],"exportFields":["code"]}`,
		`{"actions":["list"],"files":true}`, `{"actions":["list"],"unarchive":true}`,
		`{"publication":true,"initialStatus":"published"}`,
		`{"publication":true,"customActions":{"publish":{"method":"PATCH","path":"publish","permission":"asset:send","from":["draft"],"to":["published"]}}}`,
	} {
		run(t, false, "m", "asset", "-f", "code:string!", "--module-options", raw)
	}
	run(t, false, "m", "asset", "-f", "code:string", "--statuses", "pending,published", "--module-options", `{"publication":true}`)
	run(t, false, "m", "asset", "-f", "code:string", "--statuses", "draft,closed", "--module-options", `{"publication":true}`)
	run(t, false, "m", "asset", "-f", "code:string", "--export", "code", "--module-options", `{"exportFields":["code"]}`)
	if _, err := os.Stat("internal/modules/asset/asset.spec.json"); !os.IsNotExist(err) {
		t.Fatal("invalid input committed a spec")
	}
	for _, f := range []schema.Field{
		{Type: "string", ReadPermission: "asset:readNote"},
		{Type: "string", InputOnly: true}, {Type: "string", Internal: true},
		{Type: "secret"}, {Type: "text", Array: true}, {Type: "json"},
		{Type: "attachment"}, {Type: "money"}, {Type: "file"}, {Type: "image"},
	} {
		s := schema.Spec{Name: "asset", Fields: map[string]schema.Field{"notes": f}}
		if err := applyModuleOptions(&s, `{"exportFields":["notes"]}`); err == nil || !strings.Contains(err.Error(), "export") {
			t.Errorf("accepted or misdiagnosed restricted field %q, err %v", f.Type, err)
		}
	}
}
