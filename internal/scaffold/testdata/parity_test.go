package main

import (
	"crypto/rand"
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

type client struct {
	t     *testing.T
	api   http.Handler
	token string
}

func (c client) call(method, url string, body any, status int) any {
	c.t.Helper()
	var data []byte
	if body != nil {
		data, _ = json.Marshal(body)
	}
	req := httptest.NewRequest(method, "/api/v1/"+url, strings.NewReader(string(data)))
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	w := httptest.NewRecorder()
	c.api.ServeHTTP(w, req)
	if w.Code != status {
		c.t.Fatalf("%s %s: got %d, expected %d", method, url, w.Code, status)
	}
	var resp core.Record
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		c.t.Fatal(err)
	}
	if strings.Contains(w.Body.String(), "passwordHash") || strings.Contains(w.Body.String(), "refreshTokenHash") {
		c.t.Fatal("credential hash exposed")
	}
	return resp["data"]
}

type obj = core.Record

func exercise(t *testing.T, driver, dsn string) {
	db, err := store.Open(t.Context(), driver, dsn, modules.All)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	key := []byte(rand.Text() + rand.Text())
	admin := client{t, core.Handler(db, modules.All, core.Auth{Dev: true, Secret: key}, modules.OpenAPI), ""}
	t.Run("actorIndexes", func(t *testing.T) {
		query := "SELECT count(*) FROM sqlite_master WHERE type='index' AND sql LIKE '%employeeId%'"
		if driver == "postgres" {
			query = "SELECT count(*) FROM pg_indexes WHERE schemaname=current_schema() AND indexdef LIKE '%employeeId%'"
		}
		var count int
		if err := db.QueryRow(query).Scan(&count); err != nil || count < 3 {
			t.Errorf("missing actor indexes, got %d: %v", count, err)
		}
	})
	t.Run("prefixAndActor", func(t *testing.T) {
		t.Setenv("API_PREFIX", "/staff/v2/")
		t.Setenv("DEV_USER_EMPLOYEE_ID", "E-12")
		t.Setenv("DEV_USER_NAME", "Developer")
		h := core.Handler(db, modules.All, core.Auth{Dev: true, Secret: key, ActorFields: []string{"employeeId"}}, modules.OpenAPI)
		for _, tc := range []struct {
			method, path, body, match string
			status                    int
		}{
			{"GET", "/api/v1/clients", "", "", 404},
			{"GET", "/docs.json", "", "/staff/v2/auth/login", 200},
			{"POST", "/staff/v2/auth/login", "{}", "", 400},
			{"POST", "/staff/v2/clients", `{"name":"tester"}`, `"employeeId":"E-12"`, 201},
			{"GET", "/staff/v2/clients", "", "Developer", 200},
		} {
			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body)))
			if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.match) {
				t.Errorf("%s returned %d, expected %d with %q", tc.path, w.Code, tc.status, tc.match)
			}
		}
	})
	t.Run("HTTP", func(t *testing.T) {
		for _, path := range []string{"/docs.json", "/docs", "/health"} {
			req := httptest.NewRequest("GET", path, nil)
			req.Header.Set("X-Correlation-ID", "trace-for-test")
			w := httptest.NewRecorder()
			admin.api.ServeHTTP(w, req)
			if w.Code != 200 {
				t.Errorf("%s unavailable", path)
			}
			if w.Header().Get("X-Correlation-ID") != "trace-for-test" {
				t.Error("correlation lost")
			}
			if path == "/docs" && !strings.Contains(w.Body.String(), "SwaggerUIBundle") {
				t.Error("expected interactive documentation")
			}
		}
	})
	t.Run("IAM", func(t *testing.T) {
		admin.t = t
		normal := client{t, core.Handler(db, modules.All, core.Auth{Secret: key}, modules.OpenAPI), ""}
		password := " " + rand.Text() + " "
		admin.call("POST", "roles", obj{"name": "writer", "permissions": []string{"client:*"}}, 201)
		created := admin.call("POST", "users", obj{"email": " Grace@Example.org ", "fullName": "Grace", "password": password, "roles": []string{"writer"}}, 201).(obj)
		userPath := "users/" + created["userId"].(string)
		if created["email"] != "grace@example.org" {
			t.Fatal("email on create")
		}
		admin.call("PATCH", userPath, obj{"passwordHash": "rejected"}, 400)
		updated := admin.call("PATCH", userPath, obj{"email": " NEW@EXAMPLE.ORG "}, 200).(obj)
		if updated["email"] != "new@example.org" {
			t.Fatal("email on update")
		}
		admin.call("PATCH", userPath, obj{"email": "Grace@Example.org"}, 200)
		admin.call("PATCH", userPath+"/status", obj{"status": "suspended"}, 200)
		normal.call("POST", "auth/login", obj{"email": "grace@example.org", "password": password}, 401)
		admin.call("PATCH", userPath+"/status", obj{"status": "active"}, 200)
		creds := obj{"email": "grace@example.org", "password": password}
		login := normal.call("POST", "auth/login", creds, 200).(obj)
		normal.token = login["accessToken"].(string)
		normal.call("GET", "clients", nil, 200)
		normal.call("GET", "users", nil, 403)
		me := normal.call("GET", "auth/me", nil, 200).(obj)
		if me["user"].(obj)["email"] != "grace@example.org" {
			t.Fatal("bad actor")
		}
		old := obj{"refreshToken": login["refreshToken"]}
		fresh := normal.call("POST", "auth/refresh", old, 200).(obj)
		normal.call("POST", "auth/refresh", old, 401)
		normal.call("POST", "auth/refresh", obj{"refreshToken": fresh["refreshToken"]}, 401)
		login = normal.call("POST", "auth/login", creds, 200).(obj)
		normal.call("POST", "auth/change-password", obj{"currentPassword": password, "newPassword": rand.Text()}, 200)
		normal.call("POST", "auth/refresh", obj{"refreshToken": login["refreshToken"]}, 401)
		normal.call("POST", "auth/logout", nil, 200)
		admin.call("GET", "sessions", nil, 200)
		admin.call("GET", "users", nil, 200)
		rows, err := db.Query("SELECT event FROM kp_audit")
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		for rows.Next() {
			var data string
			if err := rows.Scan(&data); err != nil {
				t.Fatal(err)
			}
			if strings.Contains(data, password) || strings.Contains(data, "passwordHash") || strings.Contains(data, "refreshTokenHash") {
				t.Fatal("credential in audit")
			}
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("authHTTP", func(t *testing.T) {
		h := core.Handler(db, modules.All, core.Auth{Secret: key}, modules.OpenAPI)
		for _, tc := range []struct {
			method, path, body, code string
			status                   int
		}{
			{"POST", "login", `{"email":"user@example.org","password":"short"}`, "VALIDATION_ERROR", 400},
			{"POST", "login", `{}`, "VALIDATION_ERROR", 400},
			{"POST", "refresh", `{}`, "VALIDATION_ERROR", 400},
			{"POST", "logout", `{}`, "AUTHENTICATION_ERROR", 401},
			{"GET", "me", "", "AUTHENTICATION_ERROR", 401},
			{"POST", "change-password", `{}`, "AUTHENTICATION_ERROR", 401},
		} {
			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest(tc.method, "/api/v1/auth/"+tc.path, strings.NewReader(tc.body)))
			if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.code) {
				t.Errorf("%s got %d want %d", tc.path, w.Code, tc.status)
			}
		}
	})
	t.Run("refreshRace", func(t *testing.T) {
		admin.t = t
		normal := client{t, core.Handler(db, modules.All, core.Auth{Secret: key}, modules.OpenAPI), ""}
		password := rand.Text()
		email := "race@example.org"
		admin.call("POST", "users", obj{"email": email, "fullName": "Test", "password": password}, 201)
		login := normal.call("POST", "auth/login", obj{"email": email, "password": password}, 200).(obj)
		raw, _ := json.Marshal(obj{"refreshToken": login["refreshToken"]})
		codes := make(chan int, 2)
		for range 2 {
			go func() {
				w := httptest.NewRecorder()
				normal.api.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/auth/refresh", strings.NewReader(string(raw))))
				codes <- w.Code
			}()
		}
		if a, b := <-codes, <-codes; !(a == 200 && b == 401 || b == 200 && a == 401) {
			t.Errorf("concurrent refresh %d %d", a, b)
		}
	})
	t.Run("lockout", func(t *testing.T) {
		admin.t = t
		normal := client{t, core.Handler(db, modules.All, core.Auth{Secret: key}, modules.OpenAPI), ""}
		email := "suspended@example.org"
		password := rand.Text()
		admin.call("POST", "users", obj{"email": email, "password": password, "fullName": "S"}, 201)
		for i := 0; i < 5; i++ {
			normal.call("POST", "auth/login", obj{"email": email, "password": rand.Text()}, 401)
		}
		for i := 0; i < 5; i++ {
			normal.call("POST", "auth/login", obj{"email": email, "password": password}, 401)
		}
		normal.call("POST", "auth/login", obj{"email": email, "password": password}, 429)
	})
	t.Run("conditionalIndex", func(t *testing.T) {
		admin.t = t
		admin.call("POST", "clients", obj{"name": "P", "code": "One", "region": "A"}, 201)
		admin.call("POST", "clients", obj{"name": "Q", "code": "one", "region": "A"}, 409)
		admin.call("POST", "clients", obj{"name": "R", "code": "one", "region": "B"}, 201)
	})
	t.Run("compoundIndex", func(t *testing.T) {
		admin.t = t
		row := obj{"region": "TZA", "name": "entry"}
		admin.call("POST", "clients", row, 201)
		admin.call("POST", "clients", row, 409)
	})
	t.Run("lookup", func(t *testing.T) {
		admin.t = t
		var ids []string
		for i := 23; i >= 1; i-- {
			r := admin.call("POST", "clients", obj{"name": fmt.Sprintf("Search%02d", i)}, 201).(obj)
			ids = append(ids, r["clientId"].(string))
		}
		rows := admin.call("GET", "clients/lookup?ids="+ids[1]+",,%20"+ids[0]+","+ids[1]+",missing", nil, 200).([]any)
		if len(rows) != 2 || rows[0].(obj)["id"] != ids[1] || rows[1].(obj)["id"] != ids[0] {
			t.Error("lookup order or deduplication")
		}
		rows = admin.call("GET", "clients/lookup?q=Search", nil, 200).([]any)
		if len(rows) != 20 || rows[0].(obj)["label"] != "Search01" || rows[19].(obj)["label"] != "Search20" {
			t.Error("prefix sort or limit")
		}
		for _, q := range []string{"", "?q=", "?ids=,", "?q=Search&ids=", "?q=" + strings.Repeat("x", 101)} {
			admin.call("GET", "clients/lookup"+q, nil, 400)
		}
	})
	t.Run("references", func(t *testing.T) {
		admin.t = t
		id := admin.call("POST", "clients", obj{"name": "First"}, 201).(obj)["clientId"].(string)
		other := admin.call("POST", "clients", obj{"name": "Other"}, 201).(obj)["clientId"]
		job := admin.call("POST", "jobs", obj{"client": id}, 201).(obj)["jobId"]
		admin.call("POST", "sales", obj{"client": other, "job": job}, 422)
		sale := admin.call("POST", "sales", obj{"client": id, "job": job, "snapshot": id, "friends": []any{other}}, 201).(obj)
		if sale["clientName"] != "First" {
			t.Fatal("missing copy")
		}
		admin.call("PATCH", "clients/"+id, obj{"name": "Second"}, 200)
		s := admin.call("GET", "sales/"+sale["saleId"].(string), nil, 200).(obj)
		if s["clientName"] != "Second" || s["original"] != "First" || s["version"] != float64(1) {
			t.Fatal("incorrect sync or snapshot", s)
		}
		saved := admin.call("PATCH", "sales/"+sale["saleId"].(string), obj{"version": 1, "note": "edit"}, 200).(obj)
		if saved["clientName"] != "Second" || saved["version"] != float64(2) {
			t.Error("unrelated edit lost sync")
		}
		admin.call("PATCH", "clients/"+id+"/archive", obj{"reason": "old"}, 422)
		var n int
		if err := db.QueryRow("SELECT COUNT(*) FROM kp_audit WHERE event ->> 'eventName'='SALE_COPIES_SYNCED'").Scan(&n); err != nil || n != 1 {
			t.Fatalf("audit %d %v", n, err)
		}
	})
	t.Run("bulkAndFields", func(t *testing.T) {
		admin.t = t
		records := admin.call("POST", "clients/bulk", obj{"items": []obj{{"name": " Bulk ", "oneTime": "test"}}}, 201).([]any)
		r := records[0].(obj)
		if r["oneTime"] != nil || r["name"] != "Bulk" {
			t.Fatal("field handling")
		}
		ids := obj{"ids": []any{r["clientId"]}, "reason": "old"}
		admin.call("PATCH", "clients/bulk/archive", ids, 200)
		admin.call("GET", "clients?includeArchived=true&sort=name,-createdAt", nil, 200)
		admin.call("DELETE", "clients/"+r["clientId"].(string), nil, 400)
		admin.call("DELETE", "clients/bulk", ids, 200)
	})
	t.Run("actions", func(t *testing.T) {
		admin.t = t
		id := admin.call("POST", "clients", obj{"name": "Before"}, 201).(obj)["clientId"].(string)
		result := admin.call("GET", "sales/summary?client="+id, nil, 200).(obj)
		if result["name"] != "Before" {
			t.Fatal("query dependency")
		}
		admin.call("POST", "sales/dispatch", obj{"client": id, "fail": true}, 422)
		var emitted int
		if err := db.QueryRow("SELECT count(*) FROM kp_audit WHERE event ->> 'eventName' IN ('CLIENT_RENAMED','SALE_DISPATCHED')").Scan(&emitted); err != nil || emitted != 0 {
			t.Fatal("events persisted for rolled back action")
		}
		if admin.call("GET", "clients/"+id, nil, 200).(obj)["name"] != "Before" {
			t.Fatal("rollback failed")
		}
		admin.call("POST", "sales/dispatch", obj{"client": id, "fail": false}, 200)
		if admin.call("GET", "clients/"+id, nil, 200).(obj)["name"] != "After" {
			t.Fatal("nested action not committed")
		}
		var event string
		if err := db.QueryRow("SELECT event FROM kp_audit WHERE event ->> 'eventName'='CLIENT_RENAMED'").Scan(&event); err != nil {
			t.Fatal(err)
		}
		var e struct{ Entity, Previous, Changes obj }
		if json.Unmarshal([]byte(event), &e) != nil || e.Previous["name"] != "Before" || e.Entity["name"] != "After" || e.Changes["name"] != "After" {
			t.Error("incomplete event snapshots")
		}
		s := admin.call("POST", "sales", obj{"client": id}, 201).(obj)
		path := fmt.Sprint("sales/", s["saleId"])
		admin.call("PATCH", path+"/status", obj{"status": "paid"}, 422)
		updated := admin.call("PATCH", path+"/pay", obj{"paid": true}, 200).(obj)
		if updated["status"] != "paid" || updated["note"] != "done" {
			t.Fatal("hook not applied")
		}
	})
}
