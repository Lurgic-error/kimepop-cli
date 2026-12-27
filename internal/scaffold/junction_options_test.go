package scaffold

import (
	"fmt"
	"strings"
	"testing"
)

const pairOptions = `{"member":{"updatable":false,"authorizeLink":true,"onDelete":"restrict","onArchive":"restrict"},"group":{"updatable":false,"authorizeLink":true,"onDelete":"restrict","onArchive":"restrict"}}`
const pairFields = "member:ref(member)!,group:ref(group)!"
const pairIndex = `{"indexes":[{"fields":{"member":1,"group":1},"options":{"unique":true}}]}`

func TestJunctionOptions(t *testing.T) {
	startProject(t)
	run(t, true, "m", "member", "-f", "name:string!")
	run(t, true, "m", "group", "-f", "name:string!")
	member := read(t, "internal/modules/member/member.spec.json")
	group := read(t, "internal/modules/group/group.spec.json")
	for _, tc := range []struct {
		name  string
		args  []string
		count int
	}{
		{"enrolment", []string{"--junction", "member,group", "--module-options", `{"auditTrail":true}`}, 1},
		{"membership", []string{"--junction", "member,group", "-f", "reason:string", "--module-options", `{"indexes":[{"fields":{"reason":1}}]}`}, 2},
		{"affiliation", []string{"-f", pairFields, "--field-options", pairOptions, "--module-options", pairIndex}, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			run(t, true, append([]string{"m", tc.name}, tc.args...)...)
			file := "internal/modules/" + tc.name + "/" + tc.name + ".spec.json"
			raw := read(t, file)
			s, err := parseSpec([]byte(raw), false)
			if err != nil {
				t.Fatal(err)
			}
			for _, key := range []string{"member", "group"} {
				f := s.Fields[key]
				if !f.AuthorizeLink || !f.Immutable || !f.Required || f.OnArchive != "restrict" || f.OnDelete != "restrict" {
					t.Fatalf("%s is missing a relationship constraint", key)
				}
			}
			if len(s.Indexes) != tc.count {
				t.Fatalf("expected %d indexes, got %d", tc.count, len(s.Indexes))
			}
			api := linkedAPI(t, map[string]string{"member": member, "group": group, tc.name: raw})
			left := api.json("POST", "/api/v1/members", `{"name":"Reader"}`, 201)["memberId"]
			right := api.json("POST", "/api/v1/groups", `{"name":"Library"}`, 201)["groupId"]
			body := fmt.Sprintf(`{"member":%q,"group":%q}`, left, right)
			api.json("POST", "/api/v1/"+tc.name+"s", body, 201)
			api.json("POST", "/api/v1/"+tc.name+"s", body, 409)
		})
	}
}

func TestJunctionOptionsRejectIncompletePairs(t *testing.T) {
	startProject(t)
	run(t, true, "m", "member", "-f", "name:string!")
	run(t, true, "m", "group", "-f", "name:string!")
	for _, arg := range [][]string{
		{"--junction", "member,group", "--module-options", pairIndex},
		{"--junction", "member,group", "--module-options", strings.Replace(pairIndex, "true", "false", 1)},
		{"-f", pairFields, "--field-options", pairOptions},
		{"-f", pairFields, "--field-options", pairOptions, "--module-options", strings.Replace(pairIndex, "true", "false", 1)},
		{"-f", pairFields, "--field-options", strings.Replace(pairOptions, `"authorizeLink":true,`, "", 1), "--module-options", pairIndex},
		{"-f", pairFields, "--field-options", strings.Replace(pairOptions, "restrict", "allow", 1), "--module-options", pairIndex},
		{"-f", pairFields, "--field-options", strings.Replace(pairOptions, `"updatable":false,`, "", 1), "--module-options", pairIndex},
		{"-f", strings.Replace(pairFields, "!", "", 1), "--field-options", pairOptions, "--module-options", pairIndex},
		{"-f", strings.Replace(pairFields, "ref(group)", "ref(member)", 1), "--field-options", pairOptions, "--module-options", pairIndex},
	} {
		run(t, false, append([]string{"m", "badPair"}, arg...)...)
	}
}
