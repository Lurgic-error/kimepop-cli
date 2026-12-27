package scaffold

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestAuditHistory(t *testing.T) {
	api := linkedAPI(t, map[string]string{"shop": `{"name":"shop","auditTrail":true,"auditReads":true,"fields":{"name":"string!","memo":{"type":"string","internal":true}}}`})
	path := shopPath + "/" + api.json("POST", shopPath, `{"name":"one"}`, 201)["shopId"].(string)
	api.json("PATCH", path, `{"name":"two"}`, 200)
	api.json("GET", path, "", 200)
	w := api.call("GET", path+"/audit?event=SHOP_UPDATED", "", nil, 200)
	var rows struct{ Data []map[string]any }
	if err := json.Unmarshal(w.Body.Bytes(), &rows); err != nil || len(rows.Data) != 1 {
		t.Fatal(w.Body.String(), err)
	}
	c := rows.Data[0]["changes"].(map[string]any)["name"].(map[string]any)
	if c["before"] != "one" || c["after"] != "two" {
		t.Fatal(c)
	}
	w = api.call("GET", path+"/audit/export", "", nil, 200)
	if !strings.Contains(w.Body.String(), "SHOP_READ") || !strings.Contains(w.Body.String(), "SHOP_CREATED") || strings.Contains(w.Body.String(), "dev@localhost") || w.Header().Get("Content-Disposition") == "" {
		t.Fatal(w.Body.String())
	}
	blocked := shopPath + "/" + api.json("POST", shopPath, `{"name":"private"}`, 201)["shopId"].(string)
	api.call("GET", blocked+"/audit", "", nil, 403)
}
