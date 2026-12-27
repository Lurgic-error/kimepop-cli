package application

import (
	"strconv"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestNodeLookupValidation(t *testing.T) {
	m := Module{}
	m.Display = []string{"name"}
	var ids []string
	for i := range 201 {
		ids = append(ids, strconv.Itoa(i))
	}
	for _, tc := range []struct {
		p   Parameters
		msg string
	}{
		{nil, "lookup takes exactly one of ids or q."},
		{Parameters{"ids": {"x"}, "q": {"a"}}, "lookup takes exactly one of ids or q."},
		{Parameters{"ids": {" , , "}}, "ids must list 1 to 200 ids."},
		{Parameters{"ids": {strings.Join(ids, ",")}}, "ids must list 1 to 200 ids."},
		{Parameters{"q": {""}}, "q must be 1 to 100 characters."},
		{Parameters{"q": {strings.Repeat("a", 101)}}, "q must be 1 to 100 characters."},
	} {
		_, _, err := read(&memoryUnit{}, Request{Module: m, Route: schema.Route{Action: "lookup"}, Query: tc.p})
		if err == nil || err.Error() != tc.msg {
			t.Errorf("got %v want %s", err, tc.msg)
		}
	}
}

// The extra sort fields come from the server wrapper, never the URL.
func TestNodeListSortContract(t *testing.T) {
	m := Module{}
	m.Display = []string{"email"}
	m.ID = "userId"
	m.Statuses = []string{"active", "locked"}
	m.Fields = map[string]schema.Field{
		"email": {Type: "email"}, "lockedAt": {Type: "date", Internal: true},
		"passwordHash": {Type: "string", Internal: true}, "password": {Type: "string", InputOnly: true},
	}
	for _, tc := range []struct {
		sort  string
		extra []string
		want  string
	}{
		{"email,-createdAt lastModifiedAt", nil, ""},
		{"-lockedAt", nil, `Cannot sort by "lockedAt".`},
		{"-lockedAt", []string{"lockedAt"}, ""},
		{"passwordHash", nil, `Cannot sort by "passwordHash".`},
		{"passwordHash", []string{"passwordHash"}, ""},
		{"email", []string{"bogus", "password"}, "extraSortable contains unknown field(s): bogus, password."},
		{"password", nil, `Cannot sort by "password".`},
		{"version", nil, `Cannot sort by "version".`},
		{"userId", nil, `Cannot sort by "userId".`},
		{"status", nil, `Cannot sort by "status".`},
	} {
		m.ExtraSortable = tc.extra
		_, _, err := read(&memoryUnit{}, Request{Module: m, Route: schema.Route{Action: "list"}, Query: Parameters{"sort": {tc.sort}}})
		if err == nil && tc.want != "" || err != nil && err.Error() != tc.want {
			t.Errorf("sort %q extra %v got %v want %q", tc.sort, tc.extra, err, tc.want)
		}
	}
	_, _, err := read(&memoryUnit{}, Request{Module: m, Route: schema.Route{Action: "list"}, Query: Parameters{"status": {"bad"}}})
	if err == nil || err.Error() != "status must be one of: active, locked." {
		t.Errorf("status: %v", err)
	}
}
