package scaffold

import (
	"fmt"
	"strings"
	"testing"
)

func TestAuthorizedHierarchy(t *testing.T) {
	const spec = `{"name":"team","fields":{"name":"string!","reportsTo":{"type":"ref","to":"team","hierarchyDepth":2,"authorizeLink":true,"onArchive":"restrict"}}}`
	api := linkedAPI(t, map[string]string{"team": spec})
	const path = "/api/v1/teams"
	add := func(name string) string {
		return api.json("POST", path, fmt.Sprintf(`{"name":%q}`, name), 201)["teamId"].(string)
	}
	link := func(child, parent string, status int) {
		api.json("PATCH", path+"/"+child, fmt.Sprintf(`{"reportsTo":%q}`, parent), status)
	}
	a, b, c, d := add("a"), add("b"), add("c"), add("d")
	link(b, add("private"), 403)
	link(b, a, 200)
	link(c, b, 200)
	link(a, a, 422)
	link(a, c, 422)
	link(d, c, 422)
	link(a, d, 422)
	api.json("PATCH", path+"/"+b, `{"reportsTo":null}`, 200)
	link(d, c, 200)
	startProject(t)
	run(t, true, "m", "team")
	for _, bad := range []string{strings.Replace(spec, "Depth\":2", "Depth\":130", 1), strings.Replace(spec, `"type":"ref"`, `"array":true,"type":"ref"`, 1), strings.Replace(spec, `"to":"team"`, `"to":"team","check":false`, 1)} {
		write(t, "internal/modules/team/team.spec.json", bad)
		run(t, false, "g")
	}
}
func TestJunctionAndOneToOne(t *testing.T) {
	startProject(t)
	run(t, true, "m", "member", "-f", "name:string!")
	run(t, true, "m", "group", "-f", "name:string!")
	run(t, false, "m", "link", "--junction", "member,missing")
	run(t, true, "m", "membership", "--junction", "member,group")
	run(t, true, "m", "profile")
	profile := `{"name":"profile","fields":{"name":"string!","holder":{"type":"ref","to":"member","required":true,"oneToOne":true,"authorizeLink":true}}}`
	write(t, "internal/modules/profile/profile.spec.json", profile)
	run(t, true, "g")
	run(t, true, "doctor")
	specs := map[string]string{}
	for _, name := range []string{"member", "group", "profile", "membership"} {
		specs[name] = read(t, "internal/modules/"+name+"/"+name+".spec.json")
	}
	api := linkedAPI(t, specs)
	member := api.json("POST", "/api/v1/members", `{"name":"member"}`, 201)["memberId"].(string)
	group := api.json("POST", "/api/v1/groups", `{"name":"group"}`, 201)["groupId"].(string)
	pair := fmt.Sprintf(`{"member":%q,"group":%q}`, member, group)
	api.json("POST", "/api/v1/memberships", pair, 201)
	api.json("POST", "/api/v1/memberships", pair, 409)
	holder := fmt.Sprintf(`{"name":"example","holder":%q}`, member)
	api.json("POST", "/api/v1/profiles", holder, 201)
	api.json("POST", "/api/v1/profiles", holder, 409)
}
