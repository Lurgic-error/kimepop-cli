package scaffold

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"testing"
)

const searchSpec = `{"name":"shop","queryPolicy":{"fields":["name","region","city","day","price","tags","point","owner"],"text":["name","city"],"saved":{"north":"region[in]=A,B&search=road"},"timeoutMs":2000,"minimumGroup":2,"summary":true},"fields":{"name":"string!","city":"string","region":"string!","day":"dateOnly!","price":"decimal(16,2)!","tags":{"type":"string","array":true},"point":"coordinates","owner":{"type":"ref","to":"shop","check":false},"memo":{"type":"string","inList":false}}}`
const shopPath = "/api/v1/shops"

func shopAPI(t *testing.T) assetAPI {
	t.Helper()
	api := linkedAPI(t, map[string]string{"shop": searchSpec})
	for i, name := range []string{"road road", "road", "market", "port", "lone", "private"} {
		extra := ""
		if i != 0 {
			extra = `,"city":"city"`
		}
		api.json("POST", shopPath, fmt.Sprintf(`{"name":%q,"day":"2026-%02d-01","price":"%d.10","region":%q,"point":{"latitude":%d,"longitude":39},"tags":["local","tag%d"],"owner":"owner%d"%s}`, name, i+1, i+1, []string{"A", "A", "B", "B", "C", "A"}[i], i, i, i, extra), 201)
	}
	return api
}
func shopQuery(api assetAPI, query string) ([]map[string]any, map[string]any) {
	api.t.Helper()
	w := api.call("GET", shopPath+"?"+query, "", nil, 200)
	var result struct {
		Data []map[string]any
		Meta map[string]any
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		api.t.Fatal(err)
	}
	return result.Data, result.Meta
}
func TestAdvancedSearch(t *testing.T) {
	api := shopAPI(t)
	for q, n := range map[string]int{
		"day[gte]=2026-01-01&day[lt]=2026-03-01": 2,
		"price[gt]=1.10&price[lte]=3.10":         2,
		"region[in]=A,C&region[notIn]=C":         2,
		"city[null]=true":                        1, "city[null]=false": 4, "name[contains]=ark": 1, "name[endsWith]=rt": 1,
		"tags[has]=tag2": 1, "owner[in]=owner1,owner3": 2,
		"point[box]=-1,38,1,40": 2,
		"fuzzy=rood":            2, "saved=north": 2,
		"filter=" + url.QueryEscape(`{"all":[{"any":[{"field":"region","op":"eq","value":"A"},{"field":"region","op":"eq","value":"B"}]},{"not":{"field":"name","op":"eq","value":"port"}}]}`): 3,
	} {
		rows, _ := shopQuery(api, q)
		if len(rows) != n {
			t.Error(q, len(rows), n)
		}
	}
	rows, meta := shopQuery(api, "search=road&fields=name&facet=region&definition=true")
	if len(rows) != 2 || rows[0]["name"] != "road road" || len(rows[0]) != 2 || meta["definition"] == nil || meta["facets"].(map[string]any)["A"] != float64(2) {
		t.Fatal(rows, meta)
	}
	var ids []string
	cursor := "start"
	for range 4 {
		rows, meta = shopQuery(api, "limit=2&cursor="+url.QueryEscape(cursor))
		for _, row := range rows {
			id := row["shopId"].(string)
			if len(ids) > 0 && ids[len(ids)-1] >= id {
				t.Fatal("unstable")
			}
			ids = append(ids, id)
		}
		cursor, _ = meta["nextCursor"].(string)
		if cursor == "" {
			break
		}
	}
	if len(ids) != 5 {
		t.Fatal("cursor", ids)
	}
	for _, q := range []string{"saved=unknown", "price[lt]=abc", "memo[in]=hidden", "fields=memo", "facet=memo", "cursor=start&sort=name", "filter=" + url.QueryEscape(strings.Repeat(`{"not":`, 10)+"{}"+strings.Repeat("}", 10))} {
		api.call("GET", shopPath+"?"+q, "", nil, 400)
	}
}

func TestSummaryQueries(t *testing.T) {
	api := shopAPI(t)
	summary := func(q string) []map[string]any {
		t.Helper()
		w := api.call("GET", shopPath+"/summary?"+q, "", nil, 200)
		var result struct{ Data []map[string]any }
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result.Data
	}
	rows := summary("group=region&measure=price&distinct=region")
	if len(rows) != 2 || rows[0]["count"] != float64(2) || rows[0]["sum"] != "3.20" || rows[0]["average"] != "1.60" || rows[0]["min"] != "1.10" || rows[0]["max"] != "2.10" || rows[0]["distinctCount"] != float64(1) || rows[0]["distinct"].([]any)[0] != "A" {
		t.Fatal(rows)
	}
	rows = summary("measure=price&date=day&bucket=quarter")
	if len(rows) != 2 || rows[0]["period"] != "2026-Q1" || rows[1]["running"] != "15.50" || rows[1]["change"] != "2.90" || rows[1]["percentChange"] != "46.03" {
		t.Fatal(rows)
	}
	rows = summary("measure=price&date=day&bucket=year&yearStart=7&region[in]=A,B&pivot=region")
	if len(rows) != 1 || rows[0]["period"] != "2025" || rows[0]["count"] != float64(4) || rows[0]["pivot"].(map[string]any)["B"] != "7.20" {
		t.Fatal(rows)
	}
	if rows = summary("group=region,city&measure=price"); len(rows) != 1 || rows[0]["sum"] != "7.20" {
		t.Fatal(rows)
	}
	if rows = summary("measure=price&date=day&bucket=month"); len(rows) != 0 {
		t.Fatal("small group leaked", rows)
	}
	for _, q := range []string{"group=memo", "measure=name", "measure=price&date=day&bucket=month&yearStart=18", "distinct=memo"} {
		api.call("GET", shopPath+"/summary?"+q, "", nil, 400)
	}
}

func TestSuppressedSummary(t *testing.T) {
	api := shopAPI(t)
	for _, name := range []string{"last", "next"} {
		api.json("POST", shopPath, fmt.Sprintf(`{"name":%q,"day":"2026-08-01","price":"2.10","region":"D","city":"city"}`, name), 201)
	}
	for _, pivot := range []string{"city", "region"} {
		w := api.call("GET", shopPath+"/summary?measure=price&date=day&bucket=quarter&pivot="+pivot, "", nil, 200)
		var rows struct{ Data []map[string]any }
		if err := json.Unmarshal(w.Body.Bytes(), &rows); err != nil {
			t.Fatal(err)
		}
		first := rows.Data[0]
		if first["change"] != nil || first["percentChange"] != nil || first["running"] != first["sum"] || first["period"] == "2026-Q1" {
			t.Errorf("%s revealed suppressed values: %v", pivot, rows.Data)
		}
	}
}
