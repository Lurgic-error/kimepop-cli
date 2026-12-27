package contractgen

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func TestContractSchemaRules(t *testing.T) {
	for _, tc := range []struct{ rule, ok, bad string }{
		{`{"type":"integer","maximum":9007199254740992}`, "9007199254740992", "9007199254740993"},
		{`{"type":"number","minimum":0.01,"maximum":0.05}`, "0.01", "0.00999999999999999999999"},
		{`{"type":"boolean"}`, "true", "0"},
		{`{"type":"string","pattern":"^a","minLength":2,"maxLength":3}`, `"aa"`, `"aaaa"`},
		{`{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":2}`, "[2]", "[]"},
		{`{"type":"object","properties":{"n":{"type":"string","enum":["one","two"]}}}`, `{"n":"one"}`, `{"n":"other"}`},
	} {
		s, err := parseShape(tc.rule)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = goType(s); err != nil {
			t.Fatal(err)
		}
		var target any
		if err = decodeValue([]byte(tc.ok), tc.rule, &target); err != nil {
			t.Error(tc.ok, err)
		}
		if err = decodeValue([]byte(tc.bad), tc.rule, &target); err == nil {
			t.Error("accepted invalid value", tc.bad)
		}
	}
	for _, invalid := range []string{`{"type":"integer","minimum":null}`, `{"type":"integer","minLength":2}`, `{"type":"number","minimum":1,"maximum":0}`, `{"type":"array"}`, `{"type":"object","properties":{"bad-key":{"type":"string"}}}`, `{"type":"object","required":["missing"]}`, `{"type":"string","pattern":"["}`, `{"type":"string","enum":["x","x"]}`, `{"type":"string","maxLength":-1}`, `{"type":"string","format":"email"}`, `{"Type":"boolean"}`} {
		if !json.Valid([]byte(invalid)) {
			t.Fatal("fixture")
		}
		s, err := parseShape(invalid)
		if err == nil {
			_, err = goType(s)
		}
		if err == nil {
			t.Error("accepted invalid schema", invalid)
		}
	}
}

func TestContractParameters(t *testing.T) {
	r := httptest.NewRequest("POST", "/tickets?confirmed=true&units=3", nil)
	r.SetPathValue("ticket", "first")
	r.Header.Set("If-Match", "etag")
	rules := []parameter{{"ticket", "path", `{"type":"string","minLength":2}`, true}, {"confirmed", "query", `{"type":"boolean"}`, false}, {"units", "query", `{"type":"integer","minimum":1}`, true}, {"If-Match", "header", `{"type":"string"}`, true}}
	if err := checkParameters(r, rules); err != nil {
		t.Fatal(err)
	}
	for _, query := range []string{"units=2&confirmed=FALSE", "units=1&units=2", "units=01", "units=2.1", "units=-3", "confirmed=true", "units=0", "units=%FF"} {
		r.URL.RawQuery = query
		if checkParameters(r, rules) == nil {
			t.Fatal("accepted invalid query", query)
		}
	}
	r.URL.RawQuery = "units=2"
	r.Header.Add("If-Match", "duplicate")
	if checkParameters(r, rules) == nil {
		t.Fatal("duplicate header")
	}
}
