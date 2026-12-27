package scaffold

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestReusableValidation(t *testing.T) {
	startProject(t)
	run(t, true, "m", "office")
	raw := `{"name":"office","validators":{"area":{"countryField":"country","patterns":{"TZ":"^[0-9]{5}$","KE":"^K[0-9]+$"},"code":"AREA_CODE","messages":{"en":"Check the area code","sw":"Kagua msimbo"}}},"fields":{"name":"string!","country":"country!","billing":{"type":"string","validator":"area"},"mail":{"type":"string","validator":"area"}}}`
	file := "internal/modules/office/office.spec.json"
	write(t, file, raw)
	run(t, true, "g")
	run(t, true, "doctor")
	s, err := parseSpec([]byte(raw), false)
	if err != nil {
		t.Fatal(err)
	}
	compiled, err := compile("office", s, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := core.Module{Module: compiled, Authorize: func(core.Record, string, core.Record) bool { return true }, Validate: func(core.Record) error { return nil }}
	db, err := store.Open(t.Context(), "sqlite", ":memory:", []core.Module{m})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, []core.Module{m}, core.Auth{Dev: true}, nil)}
	const path = "/api/v1/offices"
	api.json("POST", path, `{"name":"example","country":"TZ","billing":"12345","mail":"88888"}`, 201)
	for _, tc := range []struct{ country, field, lang, message string }{{"TZ", "billing", "sw-TZ, en;q=0.4", "Kagua msimbo"}, {"KE", "mail", "en", "Check the area code"}, {"UG", "mail", "unknown", "Check the area code"}} {
		r := httptest.NewRequest("POST", path, strings.NewReader(`{"name":"example","country":"`+tc.country+`","`+tc.field+`":"bad"}`))
		r.Header.Set("Accept-Language", tc.lang)
		w := httptest.NewRecorder()
		api.h.ServeHTTP(w, r)
		var body struct {
			Message string
			Error   struct {
				Code, Rule string
				Details    []string
			}
		}
		if w.Code != 400 || json.Unmarshal(w.Body.Bytes(), &body) != nil || body.Message != tc.message || body.Error.Code != "VALIDATION_ERROR" || body.Error.Rule != "AREA_CODE" || len(body.Error.Details) != 1 || body.Error.Details[0] != tc.field {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	for _, bad := range []string{strings.Replace(raw, "^[0-9]{5}$", "(", 1), strings.Replace(raw, `"validator":"area"`, `"validator":"missing"`, 1)} {
		write(t, file, bad)
		run(t, false, "g")
	}
}
