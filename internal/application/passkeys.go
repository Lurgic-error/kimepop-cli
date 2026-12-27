package application

import (
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
)

// The application owns challenge lifetime, account policy, and session issuance.
// Only the adapter parses authenticator data or verifies signatures.
type Passkeys interface {
	Begin(registration bool, id, name string) (options Record, state string, err error)
	Verify(registration bool, id, name, credential, state string, response Record) (string, error)
}

func clearPasskeyChallenge(user Record) {
	for _, k := range []string{"_kp_pkState", "_kp_pkUntil", "_kp_pkOperation", "_kp_pkRevision"} {
		delete(user, k)
	}
}

func (a Service) passkey(tx Tx, q AuthRequest) (Record, error) {
	auth := a.auth
	if auth.Accounts == nil || auth.Passkeys == nil {
		return nil, forbidden
	}
	login := q.Operation == "passkey-start" || q.Operation == "passkey-login"
	var user Record
	var err error
	if login {
		email := strings.ToLower(strings.TrimSpace(text(q.Input, "email")))
		if email == "" {
			return nil, bad("Email is required")
		}
		user, err = findOne(tx, "users", "email", email)
	} else {
		if text(q.Actor, "userId") == "" {
			return nil, forbidden
		}
		user, err = tx.Get("users", text(q.Actor, "userId"))
	}
	if err != nil {
		return nil, err
	}
	id, name := text(user, "userId"), text(user, "email")
	active := id != "" && user["isArchived"] != true && user["status"] == "active" && user["_kp_pendingActivation"] != true && !instant(user, "lockedUntil").After(q.Now)
	if !active && q.Operation != "passkey-start" {
		return nil, nil
	}
	if q.Operation == "passkey-enroll" || q.Operation == "passkey-remove" {
		if !identity.Verify(text(q.Input, "currentPassword"), text(user, "passwordHash")) || !auth.Accounts.checkFactor(user, q.Now, text(q.Input, "code")) {
			return nil, q.audit(tx, "PASSKEY_DENIED", id, "reauthentication", nil)
		}
	}
	switch q.Operation {
	case "passkey-enroll", "passkey-start":
		options, state, err := auth.Passkeys.Begin(!login, id, name)
		if err != nil {
			return nil, forbidden
		}
		// Login options contain no account-specific data, even for a missing user.
		if !active || login && text(user, "_kp_passkey") == "" {
			return options, nil
		}
		user["_kp_pkUntil"] = q.Now.Add(2 * time.Minute).Format(time.RFC3339Nano)
		user["_kp_pkState"], user["_kp_pkOperation"], user["_kp_pkRevision"] = state, q.Operation, user["credentialRevision"]
		return options, q.save(tx, "users", id, user)
	case "passkey-remove":
		clearPasskeyChallenge(user)
		delete(user, "_kp_passkey")
		if _, err = q.revokeAll(tx, "userId", id, "passkey-removed"); err != nil {
			return nil, err
		}
		if err = q.save(tx, "users", id, user); err != nil {
			return nil, err
		}
		return Record{"removed": true}, q.audit(tx, "PASSKEY_REMOVED", id, "", nil)
	}
	required := "passkey-enroll"
	if login {
		required = "passkey-start"
	}
	if user["_kp_pkOperation"] != required || !instant(user, "_kp_pkUntil").After(q.Now) || user["_kp_pkRevision"] != user["credentialRevision"] {
		return nil, nil
	}
	response, _ := q.Input["credential"].(Record)
	credential, err := auth.Passkeys.Verify(!login, id, name, text(user, "_kp_passkey"), text(user, "_kp_pkState"), response)
	if err != nil || credential == "" || login && !auth.Accounts.checkFactor(user, q.Now, text(q.Input, "code")) {
		return nil, q.audit(tx, "PASSKEY_DENIED", id, "verification", nil)
	}
	clearPasskeyChallenge(user)
	user["_kp_passkey"] = credential
	if login {
		return a.finishLogin(tx, q, user)
	}
	if err = q.save(tx, "users", id, user); err != nil {
		return nil, err
	}
	return Record{"registered": true}, q.audit(tx, "PASSKEY_REGISTERED", id, "", nil)
}
