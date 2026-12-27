package scaffold

import (
	"encoding/json"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"strings"
	"testing"
)

func TestRelatedRecords(t *testing.T) {
	const team = `{"name":"team","fields":{"name":"string!"},"relations":{"members":{"module":"member","via":"team","fields":["name"],"effective":"period","limit":1}}}`
	const member = `{"name":"member","fields":{"name":"string!","period":"dateRange!","note":"string","team":{"type":"ref","to":"team","authorizeLink":true,"onDelete":"unlink"}}}`
	api := linkedAPI(t, map[string]string{"member": member, "team": team})
	id := api.json("POST", "/api/v1/teams", `{"name":"T"}`, 201)["teamId"].(string)
	target := "/api/v1/teams/" + id
	var path string
	for i, name := range []string{"first", "private", "second", "third"} {
		year := 2026
		if i == 3 {
			year = 2027
		}
		r := api.json("POST", "/api/v1/members", fmt.Sprintf(`{"team":%q,"name":%q,"note":"restricted","period":{"start":"%d-01-01","end":"%d-12-31"}}`, id, name, year, year), 201)
		path = "/api/v1/members/" + r["memberId"].(string)
	}
	api.json("GET", target+"?expand=other", "", 400)
	api.json("GET", target+"?expand=members&asOf=yesterday", "", 400)
	for _, tc := range []struct {
		date  string
		count float64
	}{{"2026-03-01", 2}, {"2027-04-15", 1}, {"2025-01-01", 0}} {
		r := api.json("GET", target+"?expand=members&asOf="+tc.date, "", 200)
		result := r["relations"].(core.Record)["members"].(core.Record)
		raw, _ := json.Marshal(result)
		if result["count"] != tc.count || strings.Contains(string(raw), "private") || strings.Contains(string(raw), "note") || len(result["items"].([]any)) != min(1, int(tc.count)) {
			t.Fatal(string(raw))
		}
	}
	api.json("DELETE", target, `{"reason":"withdraw"}`, 403)
	if api.json("GET", path, "", 200)["team"] != id {
		t.Fatal("partial unlink")
	}
	startProject(t)
	run(t, true, "m", "team")
	run(t, true, "m", "member")
	write(t, "internal/modules/member/member.spec.json", member)
	write(t, "internal/modules/team/team.spec.json", team)
	run(t, true, "g")
	run(t, true, "doctor")
	write(t, "internal/modules/team/team.spec.json", strings.Replace(team, `"fields":["name"]`, `"fields":["missing"]`, 1))
	run(t, false, "g")
}
func TestDependentActions(t *testing.T) {
	for _, operation := range []string{"cascade", "unlink"} {
		t.Run(operation, func(t *testing.T) {
			api := linkedAPI(t, map[string]string{"team": `{"name":"team","fields":{"name":"string!"}}`, "member": fmt.Sprintf(`{"name":"member","fields":{"name":"string!","team":{"type":"ref","to":"team","authorizeLink":true,"onDelete":%q}}}`, operation)})
			id := api.json("POST", "/api/v1/teams", `{"name":"T"}`, 201)["teamId"].(string)
			item := api.json("POST", "/api/v1/members", fmt.Sprintf(`{"name":"example","team":%q}`, id), 201)
			api.json("DELETE", "/api/v1/teams/"+id, `{"reason":"withdraw"}`, 200)
			status := 200
			if operation == "cascade" {
				status = 404
			}
			if api.json("GET", "/api/v1/members/"+item["memberId"].(string), "", status)["team"] != nil {
				t.Fatal("link remains")
			}
		})
	}
}
