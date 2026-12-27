package application_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"strings"
	"testing"
	"time"
)

func TestTrustedDevices(t *testing.T) {
	a := newAccount(t)
	key := make([]byte, 32)
	rand.Read(key)
	a.auth.Accounts = &app.AccountPolicy{DeliveryKey: key}
	a.api = a.service(a.db)
	actor := record{"userId": "u"}
	register := func() record { return a.call(t, "register-device", record{"currentPassword": a.password}, actor, "") }
	a.call(t, "register-device", record{"currentPassword": "bad"}, actor, "AUTHENTICATION_ERROR")
	d := register()
	token := d["deviceToken"].(string)
	if len(token) < 32 {
		t.Fatal("short token")
	}
	list := a.call(t, "devices", nil, actor, "")
	raw, _ := json.Marshal(list)
	if !strings.Contains(string(raw), d["deviceId"].(string)) || strings.Contains(string(raw), token) || strings.Contains(string(raw), "digest") {
		t.Fatal("unsafe device list")
	}
	login := func() {
		t.Helper()
		v := a.call(t, "login", record{"email": "user@example.org", "password": a.password, "deviceToken": token}, nil, "")
		raw, _ := json.Marshal(v)
		if strings.Contains(string(raw), token) {
			t.Fatal("device token disclosure")
		}
	}
	checkAlert := func(want bool) {
		t.Helper()
		sent, err := a.api.DeliverAccount(t.Context(), a.now, func(_ context.Context, n app.AccountNotice) error {
			if n.Action != "unrecognized-device" || n.Token != "" || n.Email != "user@example.org" {
				t.Fatal("incorrect alert")
			}
			return nil
		})
		if sent != want || err != nil {
			t.Fatal("alert", sent, err)
		}
	}
	login()
	checkAlert(false)
	input := record{"deviceId": d["deviceId"]}
	a.call(t, "forget-device", input, record{"userId": "other"}, "AUTHORIZATION_ERROR")
	a.call(t, "forget-device", input, actor, "")
	login()
	checkAlert(true)
	token = register()["deviceToken"].(string)
	a.now = a.now.Add(31 * 24 * time.Hour)
	login()
	checkAlert(true)
}
