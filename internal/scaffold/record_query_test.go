package scaffold

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

func TestRecordProjectionRules(t *testing.T) {
	const raw = `{"name":"shop","fields":{"code":"string!","price":"integer"},"customActions":{"receipt":{"builtin":"records","target":"query","method":"GET","path":"receipt","permission":"shop:receipt","projection":{"filters":{"refCode":"code"},"columns":{"units":"price"},"limit":10}}}}`
	for _, pair := range [][2]string{
		{"", ""}, {`"price":"integer"`, `"price":{"type":"integer","internal":true}`},
		{`"price":"integer"`, `"price":{"type":"integer","inList":false}`},
		{`"code":"string!"`, `"code":{"type":"string","filterable":false}`},
		{`"refCode"`, `"accessToken"`}, {`"refCode"`, `"constructor"`}, {`"units"`, `"shopId"`},
		{`"refCode":"code"`, `"first":"code","second":"code"`},
		{`"limit":10`, `"limit":0`}, {`"limit":10`, `"limit":51`},
		{`"name":"shop"`, `"name":"shop","actions":["find"]`},
	} {
		str := strings.Replace(raw, pair[0], pair[1], 1)
		spec, err := parseSpec([]byte(str), false)
		var mod schema.Module
		if err == nil {
			mod, err = compile("shop", spec, nil)
		}
		if pair[0] == "" {
			if err != nil || !mod.CustomActions["receipt"].Input["refCode"].Required {
				t.Fatalf("missing required filter: %v", err)
			}
		} else if err == nil {
			t.Fatalf("accepted %s", str)
		}
	}
}

func TestRecordProjectionOpenAPI(t *testing.T) {
	startProject(t)
	run(t, true, "m", "shop", "-f", "code:string!,price:integer", "--module-options", `{"customActions":{"receipt":{"builtin":"records","target":"query","method":"GET","path":"receipt","permission":"shop:receipt","projection":{"filters":{"refCode":"code"},"columns":{"units":"price"},"limit":10}}}}`)
	var doc struct {
		Paths map[string]map[string]struct {
			Description string
			Parameters  []struct {
				Name     string
				Required bool
			}
			Responses map[string]json.RawMessage
		}
	}
	if err := json.Unmarshal([]byte(read(t, "internal/modules/openapi.json")), &doc); err != nil {
		t.Fatal(err)
	}
	op := doc.Paths["/api/v1/shops/receipt"]["get"]
	if !strings.Contains(op.Description, "shop:read") || !strings.Contains(op.Description, "shop:receipt") ||
		len(op.Parameters) != 1 || op.Parameters[0].Name != "refCode" || !op.Parameters[0].Required ||
		!strings.Contains(string(op.Responses["200"]), `"units"`) || !strings.Contains(string(op.Responses["200"]), `"truncated"`) {
		t.Fatal("query contract missing", op.Description)
	}
}
