package main

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"kimepop.local/inventory/internal/core"
	"kimepop.local/inventory/internal/modules"
	"kimepop.local/inventory/internal/store"
)

func exercise(t *testing.T, driver, dsn string) {
	db, err := store.Open(t.Context(), driver, dsn, modules.All)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	secret := []byte(rand.Text() + rand.Text())
	handler := core.Handler(db, modules.All, core.Auth{Secret: secret}, modules.OpenAPI)
	token := ""
	request := func(method, url, body string, status int) any {
		t.Helper()
		req := httptest.NewRequest(method, "/api/v1/assets"+url, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, url, w.Code, status, w.Body.String())
		}
		var response core.Record
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		return response["data"]
	}
	sign := func(permission string) string {
		signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"sub": "test", "fullName": "Grace", "permissions": []string{permission}, "exp": time.Now().Add(time.Hour).Unix(), "private": "secret"}).SignedString(secret)
		if err != nil {
			t.Fatal(err)
		}
		return signed
	}
	request("GET", "", "", 401)
	token = sign("asset:read")
	request("POST", "", "{}", 403)
	token = sign("*")
	request("POST", "", `{"name":"A","category":"bad"}`, 400)
	request("POST", "", `{"name":"A","category":"ICT","price":"five"}`, 400)
	request("POST", "", `{"name":"A","category":"ICT","tags":[4]}`, 400)
	request("POST", "/bulk", `[{"name":"A","category":"ICT"},{}]`, 400)
	if len(request("GET", "", "", 200).([]any)) != 0 {
		t.Fatal("partial bulk write")
	}
	const body = `{"name":"Printer","category":"ICT","tags":["printer"]}`
	r := request("POST", "", body, 201).(core.Record)
	actor := r["createdBy"].(core.Record)
	if !reflect.DeepEqual(actor, core.Record{"userId": "test", "fullName": "Grace", "email": nil}) {
		t.Fatal("unexpected actor projection")
	}
	id := r["assetId"].(string)
	item := "/" + id
	request("POST", "", body, 409)
	request("PATCH", item, `{"status":"active"}`, 400)
	request("PATCH", item+"/status", `{"status":"issued"}`, 422)
	request("PATCH", item+"/issue", "{}", 422)
	request("PATCH", item+"/status", `{"status":"active","version":1}`, 200)
	request("PATCH", item, `{"price":5,"version":1}`, 409)
	issued := request("PATCH", item+"/issue", "{}", 200).(core.Record)
	if issued["status"] != "issued" || issued["issuedAt"] == nil {
		t.Fatal(issued)
	}
	if rows := request("GET", "?status=issued&category=ICT&limit=5", "", 200).([]any); len(rows) != 1 {
		t.Fatal(rows)
	}
	if rows := request("GET", "/lookup?q=Pri", "", 200).([]any); len(rows) != 1 || rows[0].(core.Record)["label"] != "Printer" {
		t.Fatal(rows)
	}
	request("POST", "/repairs", `{"asset":"missing","description":"test"}`, 422)
	request("POST", "/repairs/bulk", fmt.Sprintf(`{"items":[{"asset":%q,"description":"valid"},{"asset":"missing","description":"invalid"}]}`, id), 422)
	if rows := request("GET", "/repairs", "", 200).([]any); len(rows) != 0 {
		t.Fatal("partial child batch persisted")
	}
	repair := request("POST", "/repairs", fmt.Sprintf(`{"asset":%q,"description":"test"}`, id), 201).(core.Record)
	child := "/repairs/" + repair["repairId"].(string)
	request("PATCH", child, `{"asset":"other"}`, 400)
	request("PATCH", child, `{"description":"new"}`, 200)
	request("PATCH", item+"/archive", "{}", 400)
	request("PATCH", item+"/archive", `{"reason":"old"}`, 200)
	request("DELETE", item, `{"reason":"old"}`, 422)
	if len(request("GET", "/lookup?q=Pri", "", 200).([]any)) != 0 {
		t.Fatal("archived prefix result")
	}
	if len(request("GET", "/lookup?ids="+id, "", 200).([]any)) != 1 {
		t.Fatal("missing archived id")
	}
	restored := request("PATCH", item+"/restore", "{}", 200).(core.Record)
	if restored["status"] != "draft" {
		t.Fatal(restored)
	}
	request("PATCH", child+"/archive", `{"reason":"old"}`, 200)
	request("DELETE", child, `{"reason":"old"}`, 200)
	request("PATCH", item+"/archive", `{"reason":"old"}`, 200)
	request("DELETE", item, `{"reason":"old"}`, 200)
	request("GET", item, "", 404)
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM kp_audit").Scan(&count); err != nil || count != 11 {
		t.Fatalf("audit %d %v", count, err)
	}

	// Numeric sort must use number ordering and pagination must follow policy.
	request("POST", "/bulk", `[{"name":"A","price":10,"category":"ICT"},{"name":"B","price":2,"category":"ICT"},{"name":"C","price":1,"category":"ICT"}]`, 201)
	filtered := append([]core.Module(nil), modules.All...)
	filtered[0].Authorize = func(_ core.Record, _ string, r core.Record) bool { return r["name"] != "C" }
	handler = core.Handler(db, filtered, core.Auth{Secret: secret}, modules.OpenAPI)
	page := request("GET", "?limit=1&sort=price", "", 200).([]any)
	if len(page) != 1 || page[0].(core.Record)["name"] != "B" {
		t.Fatal(page)
	}
	if got := request("GET", "/lookup?q=C", "", 200).([]any); len(got) != 0 {
		t.Fatal(got)
	}

	// Both clients saw version 1. Exactly one may commit.
	codes := make(chan int, 2)
	for range 2 {
		go func() {
			w := httptest.NewRecorder()
			req := httptest.NewRequest("PATCH", "/api/v1/assets/"+page[0].(core.Record)["assetId"].(string), strings.NewReader(`{"version":1,"price":3}`))
			req.Header.Set("Authorization", "Bearer "+token)
			handler.ServeHTTP(w, req)
			codes <- w.Code
		}()
	}
	if a, b := <-codes, <-codes; !(a == 200 && b == 409 || a == 409 && b == 200) {
		t.Fatalf("concurrent responses %d and %d", a, b)
	}
	request("GET", "?includeArchived=maybe", "", 400)
	request("GET", "?includeArchived=true&isArchived=true", "", 400)
}
