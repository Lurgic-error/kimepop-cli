package application_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"strings"
	"testing"
	"time"
)

func TestAccountDelivery(t *testing.T) {
	a := newAccount(t)
	key := make([]byte, 32)
	rand.Read(key)
	a.auth.Accounts = &app.AccountPolicy{DeliveryKey: key}
	a.api = a.service(a.db)
	a.update(t, func(r record) { r["mustChangePassword"] = true })
	req := app.AuthRequest{Now: a.now, Operation: "invite", Input: record{"email": "user@example.org"}, Actor: record{"userId": "admin"}}
	if _, err := a.api.Authenticate(t.Context(), req); err == nil {
		t.Fatal("unauthorized invitation")
	}
	req.Grants = []string{"user:invite"}
	result, err := a.api.Authenticate(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(result)
	if strings.Contains(string(raw), "token") {
		t.Fatal("token in HTTP response")
	}
	deliver := func(op string) string {
		t.Helper()
		var ticket string
		for i := range 2 {
			sent, err := a.api.DeliverAccount(t.Context(), a.now, func(ctx context.Context, n app.AccountNotice) error {
				if n.Email != "user@example.org" || n.Action != op || len(n.Token) < 24 || ticket != "" && ticket != n.Token {
					t.Fatal("incorrect delivery")
				}
				ticket = n.Token
				if i == 0 {
					return errors.New("offline")
				}
				return nil
			})
			if !sent || (i == 0) != (err != nil) {
				t.Fatal("retry", sent, err)
			}
			a.now = a.now.Add(2 * time.Minute)
		}
		return ticket
	}
	invite := deliver("invite")
	a.call(t, "login", record{"email": "user@example.org", "password": a.password}, nil, "AUTHENTICATION_ERROR")
	next := rand.Text()
	a.call(t, "redeem", record{"token": invite, "password": next}, nil, "")
	a.call(t, "redeem", record{"token": invite, "password": next}, nil, "AUTHENTICATION_ERROR")
	a.password = next
	a.login(t)
	a.call(t, "forgot-password", record{"email": "missing@example.org"}, nil, "")
	a.call(t, "forgot-password", record{"email": "user@example.org"}, nil, "")
	reset := deliver("forgot-password")
	a.call(t, "redeem", record{"token": reset, "password": a.password + "-updated"}, nil, "")
	a.password += "-updated"
	a.login(t)
	a.call(t, "verify-email", nil, record{"userId": "u"}, "")
	verify := deliver("verify-email")
	a.call(t, "redeem", record{"token": verify}, nil, "")
	a.update(t, func(r record) {
		if r["emailVerifiedAt"] == nil {
			t.Fatal("unverified email")
		}
	})
}
