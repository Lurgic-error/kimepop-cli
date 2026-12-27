package application

import (
	"context"
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// AccountPolicy is opt-in for the local IAM profile. External identities
// continue to be managed by the configured enterprise authority.
type AccountPolicy struct {
	PasskeyOrigin   string
	ReviewDays      int
	TemporaryRoles  map[string]TemporaryRole
	EmergencyRoles  []string
	DeliveryKey     []byte
	MFAKey          []byte
	SessionLimit    int
	IdleMinutes     int
	PasswordHistory int
	PasswordLength  int
}

func (p AccountPolicy) Valid() bool {
	return p.validRoles() && (len(p.DeliveryKey) == 0 || len(p.DeliveryKey) == 32) && (len(p.MFAKey) == 0 || len(p.MFAKey) == 32) && p.SessionLimit >= 0 && p.SessionLimit <= 100 && p.IdleMinutes >= 0 && p.IdleMinutes <= 43200 && p.PasswordHistory >= 0 && p.PasswordHistory <= 10 && (p.PasswordLength == 0 || p.PasswordLength >= identity.MinimumLength && p.PasswordLength <= 256)
}
func (p *AccountPolicy) password(next string, user Record) error {
	if p == nil {
		return nil
	}
	if !p.Valid() || utf8.RuneCountInString(identity.Canonical(next)) < p.PasswordLength {
		return invalidField("password", fmt.Sprintf("Use at least %d characters", p.PasswordLength))
	}
	if user == nil || p.PasswordHistory == 0 {
		return nil
	}
	history := grantList(user["_kp_passwordHistory"])
	for _, old := range history {
		if identity.Verify(next, old) {
			return invalidField("password", "Previously used password")
		}
	}
	history = append([]string{text(user, "passwordHash")}, history...)
	user["_kp_passwordHistory"] = history[:min(len(history), p.PasswordHistory)]
	return nil
}
func (p *AccountPolicy) active(row Record, now time.Time) bool {
	return row != nil && row["isArchived"] != true && row["revokedAt"] == nil && instant(row, "expiresAt").After(now) && (p == nil || p.IdleMinutes == 0 || instant(row, "lastModifiedAt").Add(time.Duration(p.IdleMinutes)*time.Minute).After(now))
}
func (p *AccountPolicy) sessions(tx Reader, user string, now time.Time) ([]Record, error) {
	rows := []Record{}
	err := tx.Visit("sessions", Query{Equal: map[string]string{"userId": user}, Sort: []Order{{Field: "createdAt", Descending: true}}}, func(row Record) bool {
		if text(row, "userId") == user && p.active(row, now) {
			rows = append(rows, row)
		}
		return true
	})
	return rows, err
}
func (a Service) manageSessions(tx Tx, q AuthRequest) (Record, error) {
	p := a.auth.Accounts
	id := text(q.Actor, "userId")
	if p == nil || id == "" {
		return nil, forbidden
	}
	switch q.Operation {
	case "login-history":
		reader, ok := tx.(*eventTransaction).Tx.(HistoryReader)
		if !ok {
			return nil, forbidden
		}
		events := []Record{}
		err := reader.History("auth", id, "", func(e Event) bool {
			if strings.HasPrefix(e.EventName, "IAM_AUTH_LOGIN_") {
				events = append(events, Record{"event": e.EventName, "at": e.OccurredAt})
			}
			return len(events) < 100
		})
		return Record{"history": events}, err
	case "sessions":
		sessions, err := p.sessions(tx, id, q.Now)
		if err != nil {
			return nil, err
		}
		rows := []Record{}
		for _, r := range sessions {
			rows = append(rows, Record{"sessionId": r["sessionId"], "createdAt": r["createdAt"], "expiresAt": r["expiresAt"], "lastActiveAt": r["lastModifiedAt"]})
		}
		return Record{"sessions": rows}, nil
	case "end-session":
		row, err := tx.Get("sessions", text(q.Input, "sessionId"))
		if err != nil || text(row, "userId") != id {
			return nil, forbidden
		}
		if err = q.revoke(tx, row, "user-request"); err != nil {
			return nil, err
		}
	case "logout-all":
		if _, err := q.revokeAll(tx, "userId", id, "all-devices"); err != nil {
			return nil, err
		}
	default:
		return nil, forbidden
	}
	return Record{"revoked": true}, q.audit(tx, "SESSIONS_REVOKED", id, q.Operation, nil)
}

// Refresh the last-active timestamp at most once per 30 seconds. Check
// account state and credential revisions even during the touch interval.
func (auth Auth) SessionPrincipal(ctx context.Context, claims Record, grants []string, now time.Time) (Record, []string, error) {
	uid, sid := text(claims, "userId"), text(claims, "sid")
	if auth.Sessions == nil || sid == "" || uid == "" {
		return nil, nil, forbidden
	}
	var actor Record
	var current []string
	err := auth.Sessions.Transaction(ctx, func(tx Tx) error {
		row, err := tx.Get("sessions", sid)
		if err != nil || text(row, "userId") != uid || !auth.Accounts.active(row, now) {
			return forbidden
		}
		user, err := tx.Get("users", uid)
		if err != nil || user["isArchived"] == true || user["status"] != "active" || text(row, "credentialRevision") != text(user, "credentialRevision") {
			return forbidden
		}
		actor = auth.Snapshot(user)
		permitted, err := auth.Accounts.effective(tx, user, now)
		if err != nil {
			return err
		}
		current = nil
		for _, permission := range grants {
			if slices.Contains(permitted, permission) {
				current = append(current, permission)
			}
		}
		if now.Sub(instant(row, "lastModifiedAt")) >= 30*time.Second {
			q := AuthRequest{Actor: actor, Now: now}
			return q.save(tx, "sessions", sid, row)
		}
		return nil
	})
	return actor, current, err
}
