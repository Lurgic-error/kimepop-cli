package core

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestReviewedSealedFields(t *testing.T) {
	var m Module
	m.ID = "claimId"
	m.Fields = map[string]schema.Field{"evidence": {Type: "string", Classification: "restricted"}}
	input := `{"op":"update","queryBatch":[{"claimId":"first","version":1,"evidence":"private"}]}`
	if _, err := requestItems(httptest.NewRequest("PATCH", "/", strings.NewReader(input)), m, schema.Route{Bulk: true, Action: "update"}); err == nil {
		t.Fatal("accepted a private field")
	}
}
