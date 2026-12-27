package application

import (
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestFieldCombinations(t *testing.T) {
	for kind, allowed := range map[string][]bool{"atLeastOne": {false, true, true}, "atMostOne": {true, true, false}, "exactlyOne": {false, true, false}} {
		var m Module
		m.Rules = []schema.Rule{{Kind: kind, Fields: []string{"active", "count"}}}
		for i, row := range []Record{{"active": nil}, {"active": false}, {"active": false, "count": 0}} {
			if (validateRules(m, nil, row) == nil) != allowed[i] {
				t.Errorf("%s failed with %d values", kind, i)
			}
		}
	}
}
