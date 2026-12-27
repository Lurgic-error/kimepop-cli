package core

import (
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
)

var wordBoundary = regexp.MustCompile(`([a-z0-9])([A-Z])`)

func devActor(fields []string) Record {
	env := func(key, fallback string) string {
		if value := os.Getenv("DEV_USER_" + key); value != "" {
			return value
		}
		return fallback
	}
	actor := Record{"userId": env("ID", "dev-user"), "fullName": env("NAME", "Local Developer"), "email": env("EMAIL", "dev@localhost")}
	for _, key := range fields {
		name := strings.ToUpper(wordBoundary.ReplaceAllString(key, "${1}_${2}"))
		actor[key] = env(name, "dev-"+key)
	}
	return actor
}

func principal(auth Auth, r *http.Request) (Record, []string, error) {
	return principalSession(auth, r, nil)
}

// Only the account use case needs the verified local session ID. Keep it out
// of actor snapshots, public profile responses, business events and audits.
func principalSession(auth Auth, r *http.Request, sessionID *string) (Record, []string, error) {
	return checkedPrincipal(auth, r, sessionID, nil)
}

// A claim or user-supplied identifier alone is never proof of a current IAM
// session. Record this fact only after a successful local or issuer lookup.
func checkedPrincipal(auth Auth, r *http.Request, sessionID *string, live *bool) (Record, []string, error) {
	if live != nil {
		*live = false
	}
	if auth.Dev {
		return devActor(auth.ActorFields), []string{"*"}, nil
	}
	raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || len(r.Header.Values("Authorization")) != 1 {
		return nil, nil, unauthenticated
	}
	if auth.Authority != nil {
		claims, grants, err := auth.Authority.VerifyContext(r.Context(), raw)
		if err != nil || auth.Revocations == nil {
			return nil, nil, unauthenticated
		}
		id, _ := claims["jti"].(string)
		if revoked, err := auth.Revocations.Revoked(r.Context(), id); revoked || err != nil {
			return nil, nil, unauthenticated
		}
		if sid, _ := claims["sid"].(string); sid != "" && claims["principalType"] == "human" {
			issuer, _ := claims["iss"].(string)
			if revoked, err := auth.Revocations.Revoked(r.Context(), sessionRevocation(issuer, sid)); revoked || err != nil {
				return nil, nil, unauthenticated
			}
		}
		grants, err = auth.TenantPermissions(r.Context(), claims, grants)
		if err != nil {
			return nil, nil, unauthenticated
		}
		actor := auth.Snapshot(claims)
		if auth.DirectoryClient != "" && actor["principalType"] == "human" {
			id, err := auth.DirectoryIdentity(r.Context(), claims)
			if err != nil {
				return nil, nil, unauthenticated
			}
			actor["directoryId"] = id
		}
		return actor, grants, nil
	}
	claims, grants, err := auth.Tokens().Verify(raw)
	if err != nil || !tenantScopeMatches(auth, claims) {
		return nil, nil, unauthenticated
	}
	if auth.Accounts != nil {
		if !localScope(auth, claims) {
			return nil, nil, unauthenticated
		}
		actor, current, err := auth.SessionPrincipal(r.Context(), claims, grants, time.Now().UTC())
		if err != nil {
			return nil, nil, unauthenticated
		}
		if sessionID != nil {
			*sessionID, _ = claims["sid"].(string)
		}
		if live != nil {
			*live = true
		}
		return actor, current, nil
	}
	actor, current, err := confirmIssuer(r.Context(), auth, raw, claims, grants)
	if live != nil && err == nil && claims["kpSession"] == true {
		*live = true
	}
	return actor, current, err
}

type access struct {
	actor       Record
	grants      []string
	liveSession bool
}

func actorFor(auth Auth, r *http.Request, permission string) (access, error) {
	if strings.TrimSpace(permission) == "" {
		return access{}, forbidden
	}
	var live bool
	actor, grants, err := checkedPrincipal(auth, r, nil, &live)
	if err != nil {
		return access{}, err
	}
	if !auth.Allows(actor, grants, permission) {
		return access{}, forbidden
	}
	return access{actor: actor, grants: grants, liveSession: live}, nil
}

func (a api) mountAuth(mux *http.ServeMux, prefix string) {
	limit := limiter{hits: map[string]*bucket{}}
	operations := []string{"login", "refresh", "logout", "me", "change-password"}
	if a.auth.Accounts != nil {
		if a.auth.Passkeys != nil {
			operations = append(operations, "passkey-enroll", "passkey-confirm", "passkey-remove", "passkey-start", "passkey-login")
		}
		if len(a.auth.Accounts.TemporaryRoles) > 0 {
			operations = append(operations, "delegate", "approve-grant", "revoke-grant", "review-access", "emergency-access")
			if a.auth.Accounts.ReviewDays > 0 {
				operations = append(operations, "renew-grant")
			}
		}
		if len(a.auth.Accounts.DeliveryKey) > 0 {
			operations = append(operations, "invite", "forgot-password", "verify-email", "redeem")
		}
		if len(a.auth.Accounts.MFAKey) > 0 {
			operations = append(operations, "totp-start", "totp-replace", "totp-confirm", "security")
		}
		operations = append(operations, "sessions", "login-history", "end-session", "logout-all", "devices", "register-device", "forget-device")
	}
	for _, operation := range operations {
		method := "POST"
		if operation == "security" || operation == "devices" || operation == "me" || operation == "sessions" || operation == "login-history" {
			method = "GET"
		}
		mux.HandleFunc(method+" "+prefix+"/auth/"+operation, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			ip, _, _ := net.SplitHostPort(r.RemoteAddr)
			q := application.AuthRequest{Operation: operation, IP: ip, Agent: r.UserAgent(), Now: time.Now().UTC(), Input: Record{}}
			if operation != "passkey-start" && operation != "passkey-login" && operation != "forgot-password" && operation != "redeem" && operation != "login" && operation != "refresh" {
				var err error
				q.Actor, q.Grants, err = principalSession(a.auth, r, &q.SessionID)
				if err != nil {
					fail(w, err)
					return
				}
			}
			if method == "POST" && r.ContentLength != 0 {
				r.Body = http.MaxBytesReader(w, r.Body, 65536)
				if err := decode(r, &q.Input); err != nil {
					fail(w, err)
					return
				}
			}
			var refund func()
			if strings.HasPrefix(operation, "passkey-") || operation == "register-device" || operation == "forgot-password" || operation == "redeem" || operation == "verify-email" || operation == "login" || operation == "totp-start" || operation == "totp-replace" || operation == "totp-confirm" {
				email, _ := q.Input["email"].(string)
				if operation != "passkey-start" && operation != "passkey-login" && operation != "login" && operation != "forgot-password" {
					email, _ = q.Actor["userId"].(string)
				}
				if a.budgets != nil {
					coarse, fine := loginKeys(ip, email)
					var err error
					refund, err = a.budgets.ReserveLogin(r.Context(), identity.Digest(coarse), identity.Digest(fine), q.Now)
					if err != nil {
						fail(w, err)
						return
					}
				} else {
					refund = limit.charge(ip, email, q.Now)
				}
				if refund == nil {
					w.Header().Set("Retry-After", "900")
					fail(w, application.Problem{Code: "RATE_LIMITED", Message: "Too many sign-in attempts. Please try again later."})
					return
				}
			}
			data, err := a.service.Authenticate(r.Context(), q)
			if err != nil {
				fail(w, err)
				return
			}
			if refund != nil && operation != "forgot-password" && operation != "verify-email" {
				refund()
			}
			message := map[string]string{"login": "Signed in successfully.", "refresh": "Session refreshed successfully.", "logout": "Signed out successfully.", "me": "Current session retrieved successfully."}[operation]
			if operation == "change-password" {
				delete(data, "revokedCount")
				message = "Password changed successfully. Every other session has been signed out — please sign in again there. Your current access token cannot be revoked and stays valid for up to 15 more minutes regardless — if your account may be compromised, treat it as live until then."
				if data["sessionsRevoked"] == false {
					message = "Password changed successfully, but signing out your other sessions failed — please revoke them manually or contact an administrator. Your current access token also stays valid for up to 15 more minutes regardless."
				}
			}
			if a.auth.Accounts != nil && operation == "change-password" {
				message = "Password changed. Sign in again."
			}
			send(w, 200, Record{"success": true, "message": message, "data": data})
		})
	}
}
