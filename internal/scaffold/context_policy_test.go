package scaffold

import (
	"github.com/Lurgic-error/kimepop-cli/internal/schema"
	"testing"
)

func TestContextOptionsAndCompile(t *testing.T) {
	for _, tc := range []struct {
		policy string
		valid  bool
	}{
		{`{"version":1,"rules":[{"name":"read","effect":"allow","subject":"creator","actions":["find"]}]}`, true},
		{`{"version":1,"rules":[{"name":"read","effect":"allow","subject":"creator","actions":["read"]}]}`, false},
		{`{"version":1,"rules":[{"name":"read","effect":"allow","subject":"creator","role":"*","actions":["find"]}]}`, false},
		{`{"version":1,"rules":[{"name":"read","effect":"allow","subject":"creator","actions":["find"],"until":"2026-01-01T00:00:00Z","from":"2026-01-01T00:00:00Z"}]}`, false},
		{`{"version":1,"rules":[{"name":"read","effect":"allow","subject":"creator","actions":["find"],"credentials":"no"}]}`, false},
		{`{"version":1,"rules":[]}`, false},
	} {
		s := schema.Spec{Name: "claim", Fields: map[string]schema.Field{"name": {Type: "string"}}}
		err := applyModuleOptions(&s, `{"contextPolicy":`+tc.policy+`}`)
		if err == nil {
			_, err = compile("claim", s, nil)
		}
		if (err == nil) != tc.valid {
			t.Errorf("policy %s valid %v error %v", tc.policy, tc.valid, err)
		}
	}
}
