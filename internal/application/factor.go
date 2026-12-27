package application

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"slices"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
)

func (p *AccountPolicy) factorCipher() (cipher.AEAD, error) {
	if p == nil || len(p.MFAKey) != 32 {
		return nil, forbidden
	}
	b, err := aes.NewCipher(p.MFAKey)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(b)
}
func (p *AccountPolicy) checkFactor(user Record, now time.Time, code string) bool {
	if user["_kp_factor"] == nil {
		return true
	}
	if len(code) != 6 {
		recovery := grantList(user["_kp_recovery"])
		idx := slices.Index(recovery, identity.Digest(code))
		if idx < 0 {
			return false
		}
		user["_kp_recovery"] = slices.Delete(recovery, idx, idx+1)
		return true
	}
	box, err := p.factorCipher()
	if err != nil {
		return false
	}
	stored, err := base64.RawStdEncoding.DecodeString(text(user, "_kp_factor"))
	if err != nil {
		return false
	}
	secret, err := box.Open(nil, nil, stored, []byte(text(user, "userId")))
	if err != nil {
		return false
	}
	defer clear(secret)
	// Keep the largest accepted counter on the user record. Its revision
	// prevents two simultaneous requests from consuming the same time step.
	for _, step := range []int64{now.Unix() / 30, now.Unix()/30 - 1, now.Unix()/30 + 1} {
		if step <= int64(revision(user["_kp_step"])) {
			continue
		}
		var counter [8]byte
		binary.BigEndian.PutUint64(counter[:], uint64(step))
		h := hmac.New(sha1.New, secret)
		h.Write(counter[:])
		digest := h.Sum(nil)
		offset := digest[len(digest)-1] & 15
		number := (binary.BigEndian.Uint32(digest[offset:]) & 0x7fffffff) % 1000000
		if hmac.Equal([]byte(fmt.Sprintf("%06d", number)), []byte(code)) {
			user["_kp_step"] = step
			return true
		}
	}
	return false
}

// The browser reviews the exact session set. Validate its snapshot inside
// the mutation transaction too, including duplicate and foreign identifiers.
func (a Service) checkReviewedSessions(tx Tx, q AuthRequest) error {
	rows, err := a.auth.Accounts.sessions(tx, text(q.Actor, "userId"), q.Now)
	if err != nil {
		return err
	}
	ids := slices.Clone(grantList(q.Input["expectedSessions"]))
	if len(ids) == 0 || len(ids) != len(rows) {
		return ErrConflict
	}
	current := make([]string, len(rows))
	for i, r := range rows {
		current[i] = text(r, "sessionId")
	}
	slices.Sort(ids)
	slices.Sort(current)
	if !slices.Equal(ids, current) {
		return ErrConflict
	}
	return nil
}

func (a Service) factor(tx Tx, q AuthRequest) (Record, error) {
	id := text(q.Actor, "userId")
	policy := a.auth.Accounts
	box, err := policy.factorCipher()
	if err != nil || id == "" || q.SessionID == "" {
		return nil, forbidden
	}
	user, err := tx.Get("users", id)
	if err != nil {
		return nil, err
	}
	if user["status"] != "active" || user["isArchived"] == true || user["_kp_pendingActivation"] == true || instant(user, "lockedUntil").After(q.Now) {
		return nil, forbidden
	}
	current, err := tx.Get("sessions", q.SessionID)
	if err != nil || !policy.active(current, q.Now) || text(current, "userId") != id ||
		text(current, "credentialRevision") != text(user, "credentialRevision") {
		return nil, forbidden
	}
	enabled := user["_kp_factor"] != nil
	remaining := len(grantList(user["_kp_recovery"]))
	if q.Operation == "security" {
		return Record{"authenticatorEnabled": enabled, "registeredKey": text(user, "_kp_passkey") != "", "minLength": max(policy.PasswordLength, identity.MinimumLength), "codesRemaining": remaining}, nil
	}
	invalid := Problem{Code: "AUTHENTICATION_ERROR", Message: "Verification failed"}
	result := Record{}
	event := "FACTOR_REQUESTED"
	switch q.Operation {
	case "totp-start", "totp-replace":
		if enabled != (q.Operation == "totp-replace") {
			return nil, forbidden
		}
		if !identity.Verify(text(q.Input, "password"), text(user, "passwordHash")) || !policy.checkFactor(user, q.Now, text(q.Input, "code")) {
			return nil, invalid
		}
		if enabled {
			event = "FACTOR_REPLACEMENT_REQUESTED"
		}
		secret := make([]byte, 20)
		defer clear(secret)
		rand.Read(secret)
		user["_kp_pending"] = base64.RawStdEncoding.EncodeToString(box.Seal(nil, nil, secret, []byte(id)))
		user["_kp_deadline"] = q.Now.Add(5 * time.Minute).Format(time.RFC3339Nano)
		user["_kp_setupSession"] = identity.Digest(q.SessionID)
		user["_kp_setupReplacement"] = enabled
		result["secret"] = base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(secret)
	case "totp-confirm":
		if raw, present := q.Input["expectedCodes"]; present {
			if raw != remaining && raw != float64(remaining) {
				return nil, ErrConflict
			}
		}
		if !instant(user, "_kp_deadline").After(q.Now) || text(user, "_kp_pending") == "" || len(text(q.Input, "code")) != 6 ||
			user["_kp_setupSession"] != identity.Digest(q.SessionID) || user["_kp_setupReplacement"] != enabled {
			return nil, invalid
		}
		// The counter belongs to this new key. Verification failure rolls back the
		// transaction, including the staged replacement and new replay counter.
		user["_kp_factor"] = user["_kp_pending"]
		delete(user, "_kp_step")
		if !policy.checkFactor(user, q.Now, text(q.Input, "code")) {
			return nil, invalid
		}
		for _, k := range []string{"_kp_pending", "_kp_deadline", "_kp_setupSession", "_kp_setupReplacement", "_kp_devices"} {
			delete(user, k)
		}
		clearPasskeyChallenge(user)
		var hashes, codes []string
		for range 10 {
			code := rand.Text()
			hashes = append(hashes, identity.Digest(code))
			codes = append(codes, code)
		}
		user["_kp_recovery"] = hashes
		user["credentialRevision"] = rand.Text()
		result["recoveryCodes"] = codes
		if _, err = q.revokeAll(tx, "userId", id, "factor-enabled"); err != nil {
			return nil, err
		}
		event = "FACTOR_ENABLED"
		if enabled {
			event = "FACTOR_REPLACED"
		}
	default:
		return nil, forbidden
	}
	if err = q.save(tx, "users", id, user); err != nil {
		return nil, err
	}
	return result, q.audit(tx, event, id, "", nil)
}
