package core

import (
	"net/http/httptest"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestRepeatedScalarQuery(t *testing.T) {
	_, err := queryInput(httptest.NewRequest("GET", "/?owner=one&owner=two", nil), schema.Action{Input: map[string]schema.Field{"owner": {Type: "string"}}})
	if err == nil {
		t.Fatal("accepted multiple values for scalar")
	}
}

func TestMissingRoutePermissionDenied(t *testing.T) {
	if _, err := actorFor(Auth{Dev: true}, httptest.NewRequest("GET", "/", nil), ""); err == nil {
		t.Fatal("unpermissioned route accepted")
	}
}
