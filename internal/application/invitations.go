package application

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
)

type AccountNotice struct {
	EventID string    `json:"eventId"`
	Action  string    `json:"action"`
	Email   string    `json:"email"`
	Token   string    `json:"token"`
	Expires time.Time `json:"expires"`
}

const notices = "_kp_account_delivery"

func (p *AccountPolicy) deliveryCipher() (cipher.AEAD, error) {
	if p == nil || len(p.DeliveryKey) != 32 {
		return nil, forbidden
	}
	block, err := aes.NewCipher(p.DeliveryKey)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}
func (a Service) notice(tx Tx, q AuthRequest) (Record, error) {
	box, err := a.auth.Accounts.deliveryCipher()
	if err != nil {
		return nil, err
	}
	accepted := Record{"accepted": true}
	actor := text(q.Actor, "userId")
	if q.Operation == "invite" && (actor == "" || !a.auth.Allows(q.Actor, q.Grants, "user:invite")) {
		return nil, forbidden
	}
	var user Record
	if q.Operation == "verify-email" {
		if actor == "" {
			return nil, forbidden
		}
		user, err = tx.Get("users", actor)
	} else {
		email := strings.ToLower(strings.TrimSpace(text(q.Input, "email")))
		if email == "" {
			return nil, bad("Email is required")
		}
		user, err = findOne(tx, "users", "email", email)
	}
	if err != nil {
		return nil, err
	}
	id := text(user, "userId")
	if id == "" || user["status"] != "active" || user["isArchived"] == true {
		return accepted, nil
	}
	if q.Operation == "invite" {
		if user["mustChangePassword"] != true || actor == id {
			return nil, forbidden
		}
		user["_kp_pendingActivation"] = true
		user["credentialRevision"] = rand.Text()
	} else if user["_kp_pendingActivation"] == true {
		return accepted, nil
	}
	n := AccountNotice{EventID: rand.Text(), Action: q.Operation, Email: text(user, "email"), Token: identity.MintRefresh(), Expires: q.Now.Add(30 * time.Minute)}
	user["_kp_ticket"] = identity.Digest(n.Token)
	user["_kp_operation"] = n.Action
	user["_kp_recipient"] = n.Email
	user["_kp_expires"] = n.Expires.Format(time.RFC3339Nano)
	if err = q.save(tx, "users", id, user); err != nil {
		return nil, err
	}
	if err = queueNotice(tx, q, box, n); err != nil {
		return nil, err
	}
	return accepted, q.audit(tx, "DELIVERY_REQUESTED", id, q.Operation, nil)
}

func queueNotice(tx Tx, q AuthRequest, box cipher.AEAD, n AccountNotice) error {
	raw, err := json.Marshal(n)
	if err != nil {
		return err
	}
	sealed := base64.RawStdEncoding.EncodeToString(box.Seal(nil, nil, raw, []byte(n.EventID)))
	row := Record{"id": n.EventID, "version": 1, "payload": sealed, "next": q.stamp(), "expires": n.Expires.Format(time.RFC3339Nano)}
	if err = tx.Save(notices, n.EventID, 1, row); err != nil {
		return err
	}
	return nil
}

func (a Service) redeem(tx Tx, q AuthRequest) (Record, error) {
	invalid := Problem{Code: "AUTHENTICATION_ERROR", Message: "Invalid or expired account link"}
	if _, err := a.auth.Accounts.deliveryCipher(); err != nil {
		return nil, err
	}
	token := text(q.Input, "token")
	if len(token) < 24 || len(token) > 512 {
		return nil, invalid
	}
	user, err := findOne(tx, "users", "_kp_ticket", identity.Digest(token))
	if err != nil {
		return nil, err
	}
	id := text(user, "userId")
	if id == "" || !instant(user, "_kp_expires").After(q.Now) || user["email"] != user["_kp_recipient"] || user["status"] != "active" || user["isArchived"] == true {
		return nil, invalid
	}
	op := text(user, "_kp_operation")
	switch op {
	case "invite", "forgot-password":
		password := text(q.Input, "password")
		if err = a.auth.Accounts.password(password, user); err != nil {
			return nil, err
		}
		if identity.Verify(password, text(user, "passwordHash")) {
			return nil, bad("Choose a different password")
		}
		hash, err := identity.Hash(password)
		if err != nil {
			return nil, bad(err.Error())
		}
		user["passwordHash"], user["credentialRevision"], user["mustChangePassword"] = hash, rand.Text(), false
		user["failedLoginAttempts"], user["lockedUntil"] = 0, nil
		delete(user, "_kp_pendingActivation")
		delete(user, "_kp_passkey")
		clearPasskeyChallenge(user)
		if _, err = q.revokeAll(tx, "userId", id, "account-recovery"); err != nil {
			return nil, err
		}
	case "verify-email":
	default:
		return nil, invalid
	}
	clearTicket(user)
	user["emailVerifiedAt"] = q.stamp()
	if err = q.save(tx, "users", id, user); err != nil {
		return nil, err
	}
	return Record{"verified": true}, q.audit(tx, "ACCOUNT_VERIFIED", id, op, nil)
}
func clearTicket(user Record) {
	for _, key := range []string{"_kp_ticket", "_kp_operation", "_kp_recipient", "_kp_expires"} {
		delete(user, key)
	}
}

// Lease one encrypted notice. The adapter receives the same event ID on
// redelivery and must deduplicate before sending a message.
func (a Service) DeliverAccount(ctx context.Context, now time.Time, send func(context.Context, AccountNotice) error) (bool, error) {
	box, err := a.auth.Accounts.deliveryCipher()
	if err != nil {
		return false, err
	}
	var chosen Record
	err = a.repo.Transaction(ctx, func(tx Tx) error {
		chosen = nil
		if err := tx.Visit(notices, Query{Sort: []Order{{Field: "next"}}}, func(row Record) bool {
			if !instant(row, "next").After(now) {
				chosen = row
			}
			return false
		}); err != nil || chosen == nil {
			return err
		}
		id := text(chosen, "id")
		if !instant(chosen, "expires").After(now) {
			chosen = nil
			row, err := tx.Get(notices, id)
			if err != nil {
				return err
			}
			return tx.Delete(notices, id, revision(row["version"]))
		}
		chosen["next"] = now.Add(time.Minute).Format(time.RFC3339Nano)
		return (AuthRequest{Now: now}).save(tx, notices, id, chosen)
	})
	if err != nil || chosen == nil {
		return false, err
	}
	id := text(chosen, "id")
	raw, err := base64.RawStdEncoding.DecodeString(text(chosen, "payload"))
	if err != nil {
		return false, err
	}
	plain, err := box.Open(nil, nil, raw, []byte(id))
	if err != nil {
		return false, err
	}
	defer clear(plain)
	var notice AccountNotice
	if json.Unmarshal(plain, &notice) != nil || notice.EventID != id {
		return false, errors.New("invalid notice")
	}
	bounded, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	if err = send(bounded, notice); err != nil {
		return true, errors.New("account delivery failed")
	}
	return true, a.repo.Transaction(ctx, func(tx Tx) error { return tx.Delete(notices, id, revision(chosen["version"])) })
}
