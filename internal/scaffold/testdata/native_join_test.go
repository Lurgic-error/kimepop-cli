package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"kimepop.local/inventory/internal/core"
	"kimepop.local/inventory/internal/modules"
	"kimepop.local/inventory/internal/store"
)

func TestJoinedHTTP(t *testing.T) {
	db, err := store.Open(t.Context(), "sqlite", ":memory:", modules.All)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	server := httptest.NewServer(core.Handler(db, modules.All, core.Auth{Dev: true}, modules.OpenAPI))
	defer server.Close()
	request := func(method, path, body string, want int) any {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), method, server.URL+"/api/v1/"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("got %d want %d on %s", res.StatusCode, want, path)
		}
		var response struct{ Data any }
		if err := json.NewDecoder(res.Body).Decode(&response); err != nil {
			t.Fatal(err)
		}
		return response.Data
	}
	team := request("POST", "teams", `{"name":"North","note":"local"}`, 201).(core.Record)
	request("POST", "members", fmt.Sprintf(`{"name":"Ana","team":%q}`, team["teamId"]), 201)
	request("POST", "members", `{"name":"Test","team":"unknown"}`, 422)
	for _, fields := range []string{"name", "name,team"} {
		rows := request("GET", "members?name[contains]=An&fields="+fields+"&expand=club", "", 200).([]any)
		if len(rows) != 1 {
			t.Fatal("unexpected page")
		}
		group := rows[0].(core.Record)["relations"].(core.Record)["club"].(core.Record)
		items := group["items"].([]any)
		if fields == "name" {
			if len(items) != 0 {
				t.Fatal("projected out link leaked")
			}
			continue
		}
		if len(items) != 1 || len(items[0].(core.Record)) != 2 || items[0].(core.Record)["name"] != "North" {
			t.Fatal("missing related item")
		}
	}
}
