package schema

import (
	"encoding/json"
	"testing"
)

func TestSafeContent(t *testing.T) {
	for _, tc := range []struct {
		kind, raw string
		valid     bool
	}{
		{"geometry", `{"type":"Point","coordinates":[39.1,-6.9]}`, true},
		{"geometry", `{"type":"Point","coordinates":[0,91]}`, false},
		{"geometry", `{"type":"LineString","coordinates":[[0,1],[2,3]]}`, true},
		{"geometry", `{"type":"Polygon","coordinates":[[[0,0],[1,0],[0,1],[0,0]]]}`, true},
		{"geometry", `{"type":"Polygon","coordinates":[[[0,0],[1,0],[0,1],[1,1]]]}`, false},
		{"richText", `"<p>Approved <strong>copy</strong>.</p>"`, true},
		{"richText", `"<p onclick='alert(1)'>x</p>"`, false},
		{"richText", `"<script>bad()</script>"`, false},
		{"richText", `"<p><em>broken</p>"`, false},
	} {
		var v any
		if err := json.Unmarshal([]byte(tc.raw), &v); err != nil {
			t.Fatal(err)
		}
		f := Field{Type: tc.kind}
		if (f.Validate(v) == nil) != tc.valid {
			t.Error(tc.kind, tc.raw)
		}
	}
}
