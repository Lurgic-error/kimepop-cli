package application

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type ArchivePolicy struct {
	Service string `json:"service"`
	Module  string `json:"module"`
	Days    int    `json:"days"`
}

type HoldReader interface{ Held(module, id string) bool }

// ArchiveExpired uses the same authorization, version checks, relationships,
// hooks and transactional audit path as an individual archive. Never purge
// evidence or bypass the human reviewer required for permanent deletion.
func (a Service) ArchiveExpired(ctx context.Context, actor Record, grants []string, policy ArchivePolicy) (int, error) {
	if a.auth.Authority == nil || policy.Service == "" || policy.Module == "" || policy.Days < 1 || policy.Days > 36500 || actor["userId"] != policy.Service || actor["principalType"] != "service" || !slices.Contains(grants, "retention:archive") {
		return 0, forbidden
	}
	tenant, _ := a.auth.Authority.Scope()
	if tenant == "" || actor["tenantId"] != tenant || text(actor, "purpose") == "" {
		return 0, forbidden
	}
	var m Module
	for _, candidate := range a.modules {
		if candidate.Key == policy.Module {
			m = candidate
			break
		}
	}
	req := Request{Module: m, Actor: actor, Grants: grants}
	if !m.Enterprise || m.IAM || m.Authorize == nil || m.Validate == nil || !a.canRead(req, "find") || !a.canRead(req, "archive") {
		return 0, forbidden
	}
	var route schema.Route
	for _, r := range m.Routes {
		if r.Action == "archive" && !r.Bulk {
			route = r
			break
		}
	}
	if route.Event == "" {
		return 0, forbidden
	}
	a.grants = grants
	cutoff := time.Now().UTC().AddDate(0, 0, -policy.Days)
	count := 0
	err := a.transaction(ctx, func(tx Tx) error {
		count = 0
		holds, ok := tx.(*eventTransaction).Tx.(HoldReader)
		if !ok {
			return forbidden
		}
		type candidate struct {
			id      string
			version int
		}
		var batch []candidate
		err := tx.Visit(m.Key, Query{}, func(row Record) bool {
			id := text(row, m.ID)
			created, modified := instant(row, "createdAt"), instant(row, "lastModifiedAt")
			if id != "" && row["isArchived"] == false && !created.IsZero() && !modified.Before(created) && !modified.After(cutoff) && !holds.Held(m.Key, id) && m.Authorize(actor, "find", row) && m.Authorize(actor, "archive", row) {
				batch = append(batch, candidate{id, revision(row["version"])})
			}
			return len(batch) < 100
		})
		if err != nil {
			return err
		}
		for _, item := range batch {
			input := Record{"version": item.version, "reason": fmt.Sprintf("Automatic archive after %d inactive days", policy.Days)}
			if _, err := a.write(tx, m, route, actor, item.id, input, nil); err != nil {
				return err
			}
			count++
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return count, nil
}
