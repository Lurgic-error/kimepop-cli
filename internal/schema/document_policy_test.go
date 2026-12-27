package schema

import (
	"encoding/json"
	"testing"
)

func TestDocumentPolicy(t *testing.T) {
	for _, c := range []struct {
		raw     string
		allowed bool
	}{
		{`{"formats":["txt"],"classification":"restricted","maxKiB":10,"scan":true,"signature":true}`, true},
		{`{"formats":["txt"],"classification":"restricted","maxKiB":10,"scan":true,"signature":false}`, false},
		{`{"formats":["txt"],"classification":"confidential","maxKiB":10,"scan":true,"signature":false}`, true},
		{`{"formats":["txt"],"classification":"public","maxKiB":10,"scan":true,"signature":true}`, false},
		{`{"formats":["txt","pdf"],"maxKiB":8192,"scan":true,"signature":false}`, true},
		{`{"formats":["jpg"],"maxKiB":8192,"scan":true,"signature":false}`, false},
		{`{"formats":["txt","txt"],"maxKiB":8192,"scan":true,"signature":false}`, false},
		{`{"formats":["pdf"],"maxKiB":1,"scan":null,"signature":false}`, false},
		{`{"formats":["pdf"],"maxKiB":2,"signature":true}`, false},
		{`{"formats":["txt"],"maxKiB":0,"scan":false,"signature":false}`, false},
		{`{"formats":["txt"],"maxKiB":8193,"scan":false,"signature":false}`, false},
		{`{"formats":["txt"],"maxKiB":10,"scan":false,"signature":false,"unknown":true}`, false},
	} {
		var d DocumentPolicy
		if ok := json.Unmarshal([]byte(c.raw), &d) == nil && d.Valid(); ok != c.allowed {
			t.Error(c.raw)
		}
	}
}
