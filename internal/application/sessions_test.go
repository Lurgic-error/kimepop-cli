package application_test

import (
	"encoding/json"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"strings"
	"testing"
	"time"
)

func TestManagedSessions(t *testing.T) {
	a := newAccount(t)
	a.auth.Accounts = &app.AccountPolicy{SessionLimit: 2, IdleMinutes: 15, PasswordHistory: 3, PasswordLength: 16}
	a.api = a.service(a.db)
	actor := record{"userId": "u"}
	first := a.login(t)
	claims, _, err := a.auth.Tokens().Verify(first["accessToken"].(string))
	if err != nil {
		t.Fatal(err)
	}
	id := claims["sid"].(string)
	a.now = a.now.Add(time.Second)
	second := a.login(t)
	list := func() []record { t.Helper(); return a.call(t, "sessions", nil, actor, "")["sessions"].([]record) }
	if len(list()) != 2 {
		t.Fatal("missing session")
	}
	a.call(t, "end-session", record{"sessionId": id}, record{"userId": "other"}, "AUTHORIZATION_ERROR")
	a.call(t, "end-session", record{"sessionId": id}, actor, "")
	if len(list()) != 1 {
		t.Fatal("revoke")
	}
	a.call(t, "refresh", record{"refreshToken": first["refreshToken"]}, nil, "AUTHENTICATION_ERROR")
	a.now = a.now.Add(time.Second)
	a.login(t)
	a.now = a.now.Add(time.Second)
	a.login(t)
	if len(list()) != 2 {
		t.Fatal("limit")
	}
	a.call(t, "refresh", record{"refreshToken": second["refreshToken"]}, nil, "AUTHENTICATION_ERROR")
	a.call(t, "logout-all", nil, actor, "")
	if len(list()) != 0 {
		t.Fatal("unrevoked")
	}
	login := a.login(t)
	a.now = a.now.Add(time.Hour)
	a.call(t, "refresh", record{"refreshToken": login["refreshToken"]}, nil, "AUTHENTICATION_ERROR")
	history := a.call(t, "login-history", nil, actor, "")
	data, _ := json.Marshal(history)
	if !strings.Contains(string(data), "LOGIN_SUCCEEDED") || strings.Contains(string(data), "refreshToken") {
		t.Fatal("login history")
	}
}
func TestPasswordHistory(t *testing.T) {
	a := newAccount(t)
	a.auth.Accounts = &app.AccountPolicy{PasswordHistory: 2, PasswordLength: 18}
	a.api = a.service(a.db)
	actor := record{"userId": "u"}
	change := func(old, next, want string) {
		t.Helper()
		a.call(t, "change-password", record{"currentPassword": old, "newPassword": next}, actor, want)
	}
	change(a.password, "only12characters", "VALIDATION_ERROR")
	next := a.password + "-new"
	change(a.password, next, "")
	change(next, a.password, "VALIDATION_ERROR")
	a.password = next
	raw, _ := json.Marshal(a.login(t))
	if strings.Contains(string(raw), "scrypt$") || strings.Contains(string(raw), "History") {
		t.Fatal("password history disclosed")
	}
}
