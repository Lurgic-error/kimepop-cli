package scaffold

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestAdministrativeAudit(t *testing.T) {
	ms := iamModules(t)
	db, err := store.Open(t.Context(), "sqlite", ":memory:", ms)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a := core.Auth{Secret: []byte(rand.Text() + rand.Text())}
	h := core.Handler(db, ms, a, nil)
	password := rand.Text()
	call := func(grant, method, route string, input object, status int) object {
		t.Helper()
		token, err := a.Tokens().Sign(object{"userId": "operator"}, []string{grant})
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(input)
		req := httptest.NewRequest(method, "/api/v1/"+route, bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Correlation-ID", "admin-review")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s: got %d want %d", method, route, w.Code, status)
		}
		var response struct{ Data object }
		if status < 300 && json.Unmarshal(w.Body.Bytes(), &response) != nil {
			t.Fatal("invalid response")
		}
		return response.Data
	}
	role := call("*", "POST", "roles", object{"name": "operator", "permissions": []string{"item:read"}}, 201)["roleId"].(string)
	call("role:read", "PATCH", "roles/"+role, object{"permissions": []string{"*"}}, 403)
	call("*", "PATCH", "roles/"+role, object{"permissions": []string{"item:update"}}, 200)
	user := call("*", "POST", "users", object{"email": "example@example.org", "password": password, "fullName": "Test", "roles": []string{"operator"}}, 201)["userId"].(string)
	call("*", "PATCH", "users/"+user, object{"roles": []string{}, "directPermissions": []string{"item:read"}}, 200)
	call("*", "PATCH", "users/"+user+"/status", object{"status": "suspended", "reason": "review"}, 200)
	rows, err := db.Query("SELECT event FROM kp_audit WHERE module IN ('roles','users')")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	want := map[string]string{"IAM_ROLE_CREATED": "permissions", "IAM_ROLE_UPDATED": "permissions", "IAM_USER_CREATED": "roles", "IAM_USER_UPDATED": "directPermissions,roles", "IAM_USER_STATUS_CHANGED": ""}
	for rows.Next() {
		var raw string
		var event application.Event
		if rows.Scan(&raw) != nil || json.Unmarshal([]byte(raw), &event) != nil {
			t.Fatal("audit unavailable")
		}
		if strings.Contains(raw, password) || strings.Contains(raw, "passwordHash") {
			t.Fatal("credentials in audit")
		}
		fields, ok := want[event.EventName]
		if !ok || event.Actor["userId"] != "operator" || event.CorrelationID != "admin-review" || event.ID == "" || event.EventID == "" || event.Metadata["administrative"] != true {
			t.Errorf("missing attribution or classification %s", event.EventName)
		}
		if got, _ := event.Metadata["permissionFields"].(string); got != fields {
			t.Errorf("wrong grant changes %s: %q", event.EventName, got)
		}
		if event.EventName == "IAM_ROLE_UPDATED" && (event.Previous["permissions"].([]any)[0] != "item:read" || event.Entity["permissions"].([]any)[0] != "item:update") {
			t.Error("missing permission history")
		}
		delete(want, event.EventName)
	}
	if rows.Err() != nil || len(want) != 0 {
		t.Fatal("missing administrative audit", want, rows.Err())
	}
}
