package application

import (
	"crypto/rand"
	"maps"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
)

// Temporary roles are an operator-managed allowlist. IAM, operator and
// workflow eligibility cannot be delegated, even through inheritance.
type TemporaryRole struct {
	Permissions []string
	Inherits    []string
}

var roleName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`)
var caseReference = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_./-]{2,79}$`)

func (p *AccountPolicy) resolveRole(name string) []string {
	seen, stack := map[string]bool{}, map[string]bool{}
	set := map[string]bool{}
	var visit func(string) bool
	visit = func(key string) bool {
		if stack[key] {
			return false
		}
		if seen[key] {
			return true
		}
		role, ok := p.TemporaryRoles[key]
		if !ok || !roleName.MatchString(key) {
			return false
		}
		stack[key] = true
		for _, parent := range role.Inherits {
			if !visit(parent) {
				return false
			}
		}
		delete(stack, key)
		seen[key] = true
		for _, v := range role.Permissions {
			resource, action, _ := strings.Cut(v, ":")
			if !roleName.MatchString(resource) || !roleName.MatchString(action) || slices.Contains([]string{"user", "users", "session", "sessions", "role", "roles", "auth", "console", "workflow"}, strings.ToLower(resource)) {
				return false
			}
			set[v] = true
		}
		return len(set) <= 128
	}
	if !visit(name) {
		return nil
	}
	return slices.Sorted(maps.Keys(set))
}
func (p *AccountPolicy) validRoles() bool {
	if p.ReviewDays < 0 || p.ReviewDays > 90 || len(p.TemporaryRoles) > 64 {
		return false
	}
	for name := range p.TemporaryRoles {
		if len(p.resolveRole(name)) == 0 {
			return false
		}
	}
	for _, name := range p.EmergencyRoles {
		if len(p.resolveRole(name)) == 0 {
			return false
		}
	}
	return true
}

// Always recheck ordinary permissions to prevent onward delegation and
// terminate access when the delegator is suspended or loses authority.
func mayDelegate(tx Reader, id string, required []string) bool {
	user, err := tx.Get("users", id)
	if err != nil || user == nil || user["isArchived"] == true || user["_kp_pendingActivation"] == true || user["status"] != "active" {
		return false
	}
	granted, err := permissions(tx, user)
	if err != nil || !identity.Allows(granted, "user:delegate") {
		return false
	}
	for _, permission := range required {
		if !identity.Allows(granted, permission) {
			return false
		}
	}
	return true
}

// A review cannot extend the original assignment. Read-only inspection never
// renews access, even when performed by an authorized reviewer.
func (p *AccountPolicy) reviewDeadline(a Record) time.Time {
	if p.ReviewDays == 0 || a["state"] != "approved" || a["emergency"] == true {
		return time.Time{}
	}
	last := instant(a, "approvedAt")
	if reviewed := instant(a, "reviewedAt"); reviewed.After(last) {
		last = reviewed
	}
	return last.Add(time.Duration(p.ReviewDays) * 24 * time.Hour)
}

func (p *AccountPolicy) effective(tx Reader, user Record, now time.Time) ([]string, error) {
	grants, err := permissions(tx, user)
	if err != nil || p == nil || len(p.TemporaryRoles) == 0 {
		return grants, err
	}
	assignments, _ := user["_kp_assignments"].(Record)
	for _, raw := range assignments {
		a, _ := raw.(Record)
		if a["state"] != "approved" || !instant(a, "until").After(now) || instant(a, "from").IsZero() || now.Before(instant(a, "from")) {
			continue
		}
		if deadline := p.reviewDeadline(a); !deadline.IsZero() && !now.Before(deadline) {
			continue
		}
		role := text(a, "role")
		permitted := p.resolveRole(role)
		// Changes in the approved role require a fresh assignment.
		if a["scope"] != Tag(permitted) || a["emergency"] == true && !slices.Contains(p.EmergencyRoles, role) {
			continue
		}
		if a["emergency"] != true && !mayDelegate(tx, text(a, "requestedBy"), permitted) {
			continue
		}
		grants = append(grants, permitted...)
	}
	slices.Sort(grants)
	return slices.Compact(grants), nil
}

var grantOperations = map[string]string{
	"renew-grant": "user:renewGrant", "delegate": "user:delegate", "approve-grant": "user:approveGrant", "revoke-grant": "user:revokeGrant", "review-access": "user:reviewAccess", "emergency-access": "user:emergencyAccess",
}

func (a Service) assignment(tx Tx, q AuthRequest) (Record, error) {
	p := a.auth.Accounts
	actor, id := text(q.Actor, "userId"), text(q.Input, "userId")
	if p == nil || len(p.TemporaryRoles) == 0 || !p.Valid() || actor == "" || !a.auth.Allows(q.Actor, q.Grants, grantOperations[q.Operation]) {
		return nil, forbidden
	}
	emergency := q.Operation == "emergency-access"
	if emergency {
		id = actor
	}
	if id == "" {
		return nil, forbidden
	}
	user, err := tx.Get("users", id)
	if err != nil || user == nil || user["status"] != "active" || user["isArchived"] == true || user["_kp_pendingActivation"] == true {
		return nil, forbidden
	}
	assignments, _ := user["_kp_assignments"].(Record)
	if assignments == nil {
		assignments = Record{}
	}
	for key, v := range assignments {
		r, _ := v.(Record)
		if !instant(r, "until").After(q.Now) {
			delete(assignments, key)
		}
	}
	key := text(q.Input, "assignmentId")
	entry, _ := assignments[key].(Record)
	switch q.Operation {
	case "review-access":
		rows := []Record{}
		for _, k := range slices.Sorted(maps.Keys(assignments)) {
			r := maps.Clone(assignments[k].(Record))
			delete(r, "scope")
			if due := p.reviewDeadline(r); !due.IsZero() && due.Before(instant(r, "until")) {
				r["reviewBy"], r["reviewDue"] = due.Format(time.RFC3339Nano), !q.Now.Before(due)
			}
			r["assignmentId"] = k
			rows = append(rows, r)
		}
		return Record{"assignments": rows}, q.audit(tx, "ACCESS_REVIEWED", id, "", Record{"count": len(rows)})
	case "delegate", "emergency-access":
		reason, role := text(q.Input, "reason"), text(q.Input, "role")
		permitted := p.resolveRole(role)
		if len(assignments) >= 64 || !caseReference.MatchString(reason) || len(permitted) == 0 {
			return nil, forbidden
		}
		key = rand.Text()
		entry = Record{"state": "pending", "role": role, "scope": Tag(permitted), "requestedBy": actor, "reason": reason, "emergency": emergency}
		if emergency {
			if !slices.Contains(p.EmergencyRoles, role) {
				return nil, forbidden
			}
			entry["state"], entry["from"], entry["until"] = "approved", q.stamp(), q.Now.Add(15*time.Minute).Format(time.RFC3339Nano)
		} else {
			from, until := instant(q.Input, "from"), instant(q.Input, "until")
			if actor == id || !mayDelegate(tx, actor, permitted) || from.IsZero() || !until.After(from) || !until.After(q.Now) || until.After(q.Now.Add(90*24*time.Hour)) {
				return nil, forbidden
			}
			// Delegation must come from ordinary grants, never from a temporary grant.
			for _, grant := range permitted {
				if !identity.Allows(q.Grants, grant) {
					return nil, forbidden
				}
			}
			entry["from"], entry["until"] = q.Input["from"], q.Input["until"]
		}
		assignments[key] = entry
	case "approve-grant":
		if entry == nil || entry["state"] != "pending" || entry["requestedBy"] == actor || actor == id || entry["scope"] != Tag(p.resolveRole(text(entry, "role"))) {
			return nil, forbidden
		}
		if !mayDelegate(tx, text(entry, "requestedBy"), p.resolveRole(text(entry, "role"))) {
			return nil, forbidden
		}
		entry["approvedBy"], entry["state"], entry["approvedAt"] = actor, "approved", q.stamp()
	case "renew-grant":
		reason := text(q.Input, "reason")
		permitted := p.resolveRole(text(entry, "role"))
		if p.reviewDeadline(entry).IsZero() || actor == id || actor == entry["requestedBy"] || !caseReference.MatchString(reason) || len(permitted) == 0 || entry["scope"] != Tag(permitted) || !mayDelegate(tx, text(entry, "requestedBy"), permitted) {
			return nil, forbidden
		}
		entry["reviewedAt"], entry["reviewedBy"], entry["reviewReason"] = q.stamp(), actor, reason
	case "revoke-grant":
		if entry == nil {
			return nil, forbidden
		}
		delete(assignments, key)
	default:
		return nil, forbidden
	}
	user["_kp_assignments"] = assignments
	if err = q.save(tx, "users", id, user); err != nil {
		return nil, err
	}
	event := "ACCESS_" + strings.ToUpper(strings.ReplaceAll(q.Operation, "-", "_"))
	reason := text(entry, "reason")
	if q.Operation == "renew-grant" {
		reason = text(entry, "reviewReason")
	}
	return Record{"assignmentId": key}, q.audit(tx, event, id, reason, Record{"assignmentId": key, "role": entry["role"], "requestedBy": entry["requestedBy"], "until": entry["until"]})
}
