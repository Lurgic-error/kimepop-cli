package core

import (
	"encoding/json"
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAmbiguousRequestValues(t *testing.T) {
	for _, tc := range []struct {
		body  string
		valid bool
	}{
		{`{"value":1,"value":2}`, false},
		{`{"items":[{"name":"x","\u006eame":"y"}]}`, false},
		{`{"items":[{"name":"x"},{"name":"y"}]}`, true},
		{`{"count":1} {}`, false},
		{"{\"name\":\"\xff\"}", false},
		{strings.Repeat("[", 101) + strings.Repeat("]", 101), false},
		{`{"a":1,"b":[true,false,null,{"x":1.2}]}`, true},
	} {
		req := httptest.NewRequest("POST", "/", strings.NewReader(tc.body))
		var v json.RawMessage
		if got := decode(req, &v) == nil; got != tc.valid {
			t.Errorf("body %q validity %t", tc.body, got)
		}
	}
}

func TestMalformedQueryCannotDropFilter(t *testing.T) {
	r := httptest.NewRequest("GET", "/?scope=bad%ZZ&name=one", nil)
	_, err := queryInput(r, schema.Action{Input: map[string]schema.Field{"scope": {Type: "string"}, "name": {Type: "string"}}})
	if err == nil {
		t.Fatal("malformed filter silently dropped")
	}
}
