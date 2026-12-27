package application

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
)

type Revocations interface {
	Revoked(context.Context, string) (bool, error)
}

// TokenAuthority is implemented by the configured enterprise verifier.
type TokenAuthority interface {
	VerifyContext(context.Context, string) (map[string]any, []string, error)
	Verify(string) (map[string]any, []string, error)
	Scope() (string, string)
}

type Auth struct {
	Isolated                      bool
	SessionTenant, SessionPurpose string
	DirectoryClient               string
	PrivateCache                  bool
	Passkeys                      Passkeys
	Accounts                      *AccountPolicy
	Sessions                      Repository
	Authority                     TokenAuthority
	Revocations                   Revocations
	Dev                           bool
	Secret                        []byte
	Issuer, Audience              string
	ActorFields, ActorDateFields  []string
}

func (auth Auth) Tokens() identity.Tokens {
	return identity.Tokens{Secret: auth.Secret, Issuer: auth.Issuer, Audience: auth.Audience}
}

// Snapshot projects an already authenticated identity or a stored scalar ID.
// Authentication itself always requires a verified principal.
func (auth Auth) Snapshot(user any) Record {
	fields, _ := user.(Record)
	if id, ok := user.(string); ok {
		fields = Record{"userId": id}
	}
	if fields == nil {
		return nil
	}
	// Only project scalar attributes. Never copy nested claims or credentials.
	actor := Record{}
	for _, key := range []string{"userId", "id", "_id"} {
		if fields[key] != nil {
			actor["userId"] = fields[key]
			break
		}
	}
	if _, ok := actor["userId"].(string); !ok {
		actor["userId"] = nil
	}
	for _, k := range append([]string{"email", "fullName"}, auth.ActorFields...) {
		v := fields[k]
		if k == "fullName" && v == nil {
			v = fields["name"]
		}
		actor[k] = nil
		switch v := v.(type) {
		case string:
			actor[k] = v
			if slices.Contains(auth.ActorDateFields, k) {
				for _, layout := range []string{time.RFC3339Nano, time.DateOnly} {
					if date, err := time.Parse(layout, v); err == nil {
						actor[k] = date.UTC()
						break
					}
				}
			}
		case bool, float64, int, int64, time.Time:
			actor[k] = v
		}
	}
	if auth.Authority != nil {
		for _, k := range []string{"principalType", "purpose", "tenantId"} {
			actor[k] = fields[k]
		}
	}
	return actor
}

func text(r Record, k string) string { s, _ := r[k].(string); return s }
func instant(r Record, k string) time.Time {
	v, _ := time.Parse(time.RFC3339Nano, text(r, k))
	return v
}

func findOne(tx Reader, key, field, value string) (Record, error) {
	var found Record
	err := tx.Visit(key, Query{Equal: map[string]string{field: value}}, func(row Record) bool { found = row; return false })
	return found, err
}

// SeedIAM is a local, one-time bootstrap. No public registration endpoint
// can select the first administrator.
func SeedIAM(ctx context.Context, repo Repository, modules []Module, seed []byte, email, password string) error {
	var roles []Record
	if err := json.Unmarshal(seed, &roles); err != nil {
		return err
	}
	app := Service{modules: modules, repo: repo}
	return app.transaction(ctx, func(tx Tx) error {
		var users, role Module
		for _, m := range modules {
			if m.IAM && m.Key == "users" {
				users = m
			}
			if m.IAM && m.Key == "roles" {
				role = m
			}
		}
		if users.Key == "" || role.Key == "" {
			return errors.New("install IAM first")
		}
		for _, key := range []string{"users", "roles"} {
			exists := false
			if err := tx.Visit(key, Query{}, func(Record) bool { exists = true; return false }); err != nil {
				return err
			}
			if exists {
				return errors.New("IAM already initialized")
			}
		}
		create := func(m Module, body Record) (Record, error) {
			for _, route := range m.Routes {
				if route.Action == "create" && !route.Bulk {
					return app.write(tx, m, route, Record{"userId": "bootstrap"}, "", body, nil)
				}
			}
			return nil, forbidden
		}
		hasAdmin := false
		for _, item := range roles {
			system := item["isSystem"] == true
			delete(item, "isSystem")
			r, err := create(role, item)
			if err != nil {
				return err
			}
			if system {
				r["isSystem"] = true
				r["version"] = 2
				if err = tx.Save("roles", text(r, "roleId"), 2, r); err != nil {
					return err
				}
			}
			if item["name"] == "administrator" {
				hasAdmin = true
			}
		}
		if !hasAdmin {
			return errors.New("missing administrator seed role")
		}
		_, err := create(users, Record{"email": email, "fullName": "Administrator", "password": password, "roles": []any{"administrator"}})
		return err
	})
}

func prepareIdentity(m Module, action string, r, input Record) error {
	if !m.IAM {
		return nil
	}
	if m.Key == "users" && action == "create" {
		hash, err := identity.Hash(text(input, "password"))
		if err != nil {
			return bad(err.Error())
		}
		r["passwordHash"] = hash
	}
	if m.Key == "roles" && action == "delete" && r["isSystem"] == true {
		return rule("A system role cannot be deleted")
	}
	if m.Key == "sessions" && action == "archive" {
		r["revokedAt"] = r["archivedAt"]
		r["revokedReason"] = "administrator"
	}
	return nil
}

type AuthRequest struct {
	Operation, IP, Agent string
	SessionID            string // supplied by the verified local transport, never by request JSON
	Input, Actor         Record
	Grants               []string
	Now                  time.Time
}

func (q AuthRequest) stamp() string { return q.Now.Format(time.RFC3339Nano) }
func (q AuthRequest) audit(tx Tx, name, id, reason string, metadata Record) error {
	if metadata == nil {
		metadata = Record{}
	}
	metadata["ipAddress"], metadata["userAgent"] = q.IP, q.Agent
	module, event := "auth", "IAM_AUTH_"+name
	if name == "PASSWORD_CHANGED" {
		module, event = "users", "IAM_USER_PASSWORD_CHANGED"
	}
	return tx.Audit(Event{EventName: event, Module: module, ID: id, Entity: Record{"userId": id}, Metadata: metadata, OccurredAt: q.stamp(), Actor: q.Actor, Reason: reason})
}

func (q AuthRequest) save(tx Tx, module, id string, r Record) error {
	old := revision(r["version"])
	if old == 0 {
		return ErrConflict
	}
	r["version"], r["lastModifiedAt"] = old+1, q.stamp()
	return tx.Save(module, id, old+1, r)
}

// Both the signed claims and /auth/me must expose an array, even before
// a user's first grant or after their last grant has been revoked.
func issuerGrants(grants []string) []string {
	if grants == nil {
		return []string{}
	}
	return grants
}

// Authentication failures that update a lockout or revoke a token family
// must commit those writes before the caller receives a 401.
func (a Service) Authenticate(ctx context.Context, q AuthRequest) (Record, error) {
	if q.Operation == "me" {
		return Record{"user": q.Actor, "permissions": issuerGrants(q.Grants)}, nil
	}
	var response Record
	err := a.transaction(ctx, func(tx Tx) error {
		var err error
		if _, reviewed := q.Input["expectedSessions"]; reviewed && a.auth.Accounts != nil {
			switch q.Operation {
			case "totp-confirm", "passkey-remove", "logout-all", "change-password":
				if err := a.checkReviewedSessions(tx, q); err != nil {
					return err
				}
			}
		}
		switch q.Operation {
		case "passkey-enroll", "passkey-confirm", "passkey-start", "passkey-login", "passkey-remove":
			response, err = a.passkey(tx, q)
		case "invite", "forgot-password", "verify-email":
			response, err = a.notice(tx, q)
		case "redeem":
			response, err = a.redeem(tx, q)
		case "totp-start", "totp-confirm", "totp-replace", "security":
			response, err = a.factor(tx, q)
		case "delegate", "approve-grant", "revoke-grant", "review-access", "renew-grant", "emergency-access":
			response, err = a.assignment(tx, q)
		case "devices", "register-device", "forget-device":
			response, err = a.device(tx, q)
		case "sessions", "end-session", "logout-all", "login-history":
			response, err = a.manageSessions(tx, q)
		case "login":
			response, err = a.login(tx, q)
		case "refresh", "logout":
			response, err = a.rotate(tx, q)
		case "change-password":
			response, err = a.changePassword(tx, q)
		default:
			return forbidden
		}
		return err
	})
	if errors.Is(err, ErrConflict) && q.Operation == "refresh" {
		response = nil
		err = nil
	}
	if err != nil {
		return nil, err
	}
	if response == nil {
		msg := "Email or password is incorrect."
		if q.Operation == "refresh" {
			msg = "Your session has expired. Sign in again."
		}
		if q.Operation == "change-password" {
			msg = "Your current password is incorrect."
		}
		return nil, Problem{Code: "AUTHENTICATION_ERROR", Message: msg}
	}
	if q.Operation == "change-password" {
		return a.finishPasswordChange(ctx, q, text(response, "credentialRevision")), nil
	}
	return response, nil
}

func (a Service) login(tx Tx, q AuthRequest) (Record, error) {
	email := strings.ToLower(strings.TrimSpace(text(q.Input, "email")))
	password := text(q.Input, "password")
	if email == "" {
		return nil, invalidField("email", "Email is required.")
	}
	if utf8.RuneCountInString(password) < identity.MinimumLength {
		return nil, invalidField("password", "Password must be at least 12 characters.")
	}
	user, err := findOne(tx, "users", "email", email)
	if err != nil {
		return nil, err
	}
	valid := identity.Verify(password, text(user, "passwordHash"))
	id := text(user, "userId")
	if user == nil || user["isArchived"] == true {
		return nil, q.audit(tx, "LOGIN_FAILED", email, "unknown-email", Record{"email": email})
	}
	if !valid || user["_kp_pendingActivation"] == true || !a.auth.Accounts.checkFactor(user, q.Now, text(q.Input, "code")) {
		n := revision(user["failedLoginAttempts"])
		user["failedLoginAttempts"] = n + 1
		if n >= 4 {
			user["lockedUntil"] = q.Now.Add(15 * time.Minute).Format(time.RFC3339Nano)
		}
		if err = q.save(tx, "users", id, user); err != nil {
			return nil, err
		}
		return nil, q.audit(tx, "LOGIN_FAILED", id, "wrong-password", Record{"userId": id, "attempts": n + 1})
	}
	if instant(user, "lockedUntil").After(q.Now) {
		return nil, q.audit(tx, "LOGIN_FAILED", id, "locked", Record{"userId": id})
	}
	if user["status"] != "active" {
		return nil, Problem{Code: "AUTHENTICATION_ERROR", Message: "This account is not active."}
	}
	return a.finishLogin(tx, q, user)
}
func (a Service) finishLogin(tx Tx, q AuthRequest, user Record) (Record, error) {
	id := text(user, "userId")
	var err error
	if err = a.auth.Accounts.deviceAlert(tx, user, q); err != nil {
		return nil, err
	}
	user["failedLoginAttempts"], user["lastLoginAt"], user["lockedUntil"] = 0, q.stamp(), nil
	if err = q.save(tx, "users", id, user); err != nil {
		return nil, err
	}
	return a.issue(tx, q, user, rand.Text(), "LOGIN_SUCCEEDED")
}

func (a Service) issue(tx Tx, q AuthRequest, user Record, family, event string) (Record, error) {
	q.Actor = a.auth.Snapshot(user)
	grants, err := a.auth.Accounts.effective(tx, user, q.Now)
	if err != nil {
		return nil, err
	}
	refresh, id := identity.MintRefresh(), rand.Text()
	snapshot := q.Actor
	if p := a.auth.Accounts; p != nil {
		if !p.Valid() {
			return nil, forbidden
		}
		snapshot = detached(q.Actor)
		snapshot["sid"] = id
		snapshot["kpSession"] = true
		snapshot["kpTenant"] = a.auth.SessionTenant
		snapshot["kpPurpose"] = a.auth.SessionPurpose
		if p.SessionLimit > 0 {
			sessions, err := p.sessions(tx, text(user, "userId"), q.Now)
			if err != nil {
				return nil, err
			}
			for _, prior := range sessions[min(len(sessions), p.SessionLimit-1):] {
				if err := q.revoke(tx, prior, "session-limit"); err != nil {
					return nil, err
				}
			}
		}
	}
	if a.auth.Isolated {
		snapshot = detached(snapshot)
		snapshot["tenant"] = a.auth.SessionTenant
		snapshot["purpose"] = a.auth.SessionPurpose
	}
	access, err := a.auth.Tokens().Sign(snapshot, issuerGrants(grants))
	if err != nil {
		return nil, err
	}

	session := Record{"credentialRevision": user["credentialRevision"], "sessionId": id, "userId": user["userId"], "refreshTokenHash": identity.Digest(refresh), "familyId": family, "expiresAt": q.Now.Add(identity.RefreshLifetime).Format(time.RFC3339Nano), "isArchived": false, "createdAt": q.stamp(), "lastModifiedAt": q.stamp(), "version": 1, "ipAddress": q.IP, "userAgent": q.Agent, "createdBy": q.Actor}
	if err = tx.Save("sessions", id, 1, session); err != nil {
		return nil, err
	}
	metadata := Record{}
	if event == "REFRESHED" {
		metadata["familyId"] = family
	}
	if err = q.audit(tx, event, text(user, "userId"), "", metadata); err != nil {
		return nil, err
	}
	var users Module
	users.IAM = true
	for _, m := range a.modules {
		if m.IAM && m.Key == "users" {
			users = m
			break
		}
	}
	safe := public(users, user, false)
	return Record{"accessToken": access, "refreshToken": refresh, "user": safe}, nil
}

func (q AuthRequest) revoke(tx Tx, session Record, reason string) error {
	session["revokedAt"], session["revokedReason"] = q.stamp(), reason
	return q.save(tx, "sessions", text(session, "sessionId"), session)
}

func (q AuthRequest) revokeAll(tx Tx, field, id, reason string, keep ...string) (int, error) {
	var sessions []Record
	err := tx.Visit("sessions", Query{Equal: map[string]string{field: id}}, func(s Record) bool {
		if s["revokedAt"] == nil && !slices.Contains(keep, text(s, "credentialRevision")) {
			sessions = append(sessions, s)
		}
		return true
	})
	if err != nil {
		return 0, err
	}
	for _, s := range sessions {
		if err := q.revoke(tx, s, reason); err != nil {
			return 0, err
		}
	}
	return len(sessions), nil
}

func (a Service) rotate(tx Tx, q AuthRequest) (Record, error) {
	token := text(q.Input, "refreshToken")
	if token == "" && q.Operation != "logout" {
		return nil, invalidField("refreshToken", "A refresh token is required.")
	}
	session, err := findOne(tx, "sessions", "refreshTokenHash", identity.Digest(token))
	if err != nil {
		return nil, err
	}
	if session != nil && !identity.MatchesRefresh(token, text(session, "refreshTokenHash")) {
		session = nil
	}
	id, family := text(session, "userId"), text(session, "familyId")
	if q.Operation == "logout" {
		if session != nil && session["revokedAt"] == nil && (q.Actor == nil || q.Actor["userId"] == id) {
			if err = q.revoke(tx, session, "logout"); err != nil {
				return nil, err
			}
			if err = q.audit(tx, "LOGGED_OUT", id, "", Record{"familyId": family}); err != nil {
				return nil, err
			}
		}
		return Record{"revoked": true}, nil
	}
	if session == nil {
		return nil, nil
	}
	if session["revokedAt"] != nil || session["isArchived"] == true {
		if _, err = q.revokeAll(tx, "familyId", family, "refresh-token-reuse"); err != nil {
			return nil, err
		}
		return nil, q.audit(tx, "SESSION_REUSE_DETECTED", id, "A retired refresh token was presented.", Record{"familyId": family, "userId": id})
	}
	if !a.auth.Accounts.active(session, q.Now) {
		return nil, nil
	}
	user, err := tx.Get("users", id)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return nil, err
	}
	if user == nil || user["isArchived"] == true || user["status"] != "active" || text(user, "credentialRevision") != text(session, "credentialRevision") {
		_, err = q.revokeAll(tx, "familyId", family, "account-inactive")
		return nil, err
	}
	if err = q.revoke(tx, session, "rotated"); err != nil {
		return nil, err
	}
	return a.issue(tx, q, user, family, "REFRESHED")
}

func (a Service) changePassword(tx Tx, q AuthRequest) (Record, error) {
	id := text(q.Actor, "userId")
	user, err := tx.Get("users", id)
	if errors.Is(err, ErrNotFound) || err == nil && user["isArchived"] == true {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	current, next := text(q.Input, "currentPassword"), text(q.Input, "newPassword")
	if current == "" {
		return nil, invalidField("currentPassword", "Your current password is required.")
	}
	if identity.Canonical(current) == identity.Canonical(next) {
		return nil, invalidField("newPassword", "The new password must differ from the current one.")
	}
	if utf8.RuneCountInString(identity.Canonical(next)) < identity.MinimumLength {
		return nil, invalidField("password", "Password must be at least 12 characters.")
	}
	if !identity.Verify(current, text(user, "passwordHash")) || !a.auth.Accounts.checkFactor(user, q.Now, text(q.Input, "code")) {
		return nil, nil
	}
	if err := a.auth.Accounts.password(next, user); err != nil {
		return nil, err
	}
	hash, err := identity.Hash(next)
	if err != nil {
		return nil, bad(err.Error())
	}
	// Invalidate all earlier refresh tokens in the password transaction.
	// A failure enumerating sessions must never leave those tokens usable.
	clearTicket(user)
	user["credentialRevision"] = rand.Text()
	user["passwordHash"], user["mustChangePassword"] = hash, false
	if err = q.save(tx, "users", id, user); err != nil {
		return nil, err
	}
	return Record{"credentialRevision": user["credentialRevision"]}, q.audit(tx, "PASSWORD_CHANGED", id, "", nil)
}

func (a Service) finishPasswordChange(ctx context.Context, q AuthRequest, current string) Record {
	id := text(q.Actor, "userId")
	var count int
	err := a.transaction(ctx, func(tx Tx) error {
		var err error
		count, err = q.revokeAll(tx, "userId", id, "password-changed", current)
		return err
	})
	if err == nil {
		return Record{"changed": true, "sessionsRevoked": true, "revokedCount": count}
	}
	slog.Error("password changed but session cleanup failed")
	if auditErr := a.transaction(ctx, func(tx Tx) error {
		return q.audit(tx, "SESSION_REVOCATION_FAILED", id, "session cleanup failed", nil)
	}); auditErr != nil {
		slog.Error("unable to audit session cleanup")
	}
	return Record{"changed": true, "sessionsRevoked": false}
}
