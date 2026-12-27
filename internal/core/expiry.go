package core

import (
	"net/http"
	"os"
	"regexp"
	"strings"

	"github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
)

var expiryActor = regexp.MustCompile(`^deadline-[a-f0-9]{64}-v[0-9]+$`)

// Ordinary endpoint authentication has succeeded. Additionally require the
// signed service identity, not a field projected into the public actor.
func (a api) bindExpiry(r *http.Request, req *application.Request) error {
	proof := r.Header.Values("X-Kimepop-Expiry")
	user, _ := req.Actor["userId"].(string)
	m := req.Module
	timer := m.Schedule != nil && m.Schedule.ExpireFrom != "" && req.Route.Action == "changeStatus"
	if !timer && len(proof) == 0 && !expiryActor.MatchString(user) {
		return nil
	}
	if !timer || len(proof) != 1 || len(proof[0]) != 64 || req.Route.Bulk || r.Method != http.MethodPatch ||
		r.URL.RawQuery != "" || req.ID == "" || a.auth.Dev || a.auth.Isolated || a.auth.Authority != nil ||
		a.auth.Accounts != nil || a.auth.SessionTenant != "" || a.auth.SessionPurpose != "" ||
		os.Getenv("KIMEPOP_TENANT_MODE") != "" || os.Getenv("TENANT_ID") != "" || os.Getenv("SERVICE_PURPOSE") != "" {
		return forbidden
	}
	id, _ := m.ExpiryJob()
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || user != id || len(r.Header.Values("Authorization")) != 1 {
		return forbidden
	}
	claims, _, err := a.auth.Tokens().Verify(token)
	expires, fits := identity.ExpiryProfile(token, id, m.Key)
	if err != nil || !fits || claims["principalType"] != "service" || claims["userId"] != id {
		return forbidden
	}
	req.Expiry = &application.ExpiryCall{Record: req.ID, Proof: proof[0], Until: expires}
	return nil
}
