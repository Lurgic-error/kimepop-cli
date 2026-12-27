package application

import (
	"context"
	"errors"
	"slices"
	"strings"
)

type DirectoryEntry struct {
	ExternalID, UserName string
	Active               bool
}

// SyncDirectory applies one complete, nonempty snapshot. Ownership cannot
// cross sources or overwrite independently provisioned SCIM users.
func (a Service) SyncDirectory(ctx context.Context, q DirectoryCommand, source string, entries []DirectoryEntry) (int, error) {
	if a.auth.Authority == nil || a.auth.DirectoryClient == "" || q.Actor["userId"] != a.auth.DirectoryClient || q.Actor["principalType"] != "service" || !slices.Contains(q.Grants, "directory:write") || !slices.Contains(q.Grants, "directory:sync") {
		return 0, forbidden
	}
	tenant, audience := a.auth.Authority.Scope()
	if tenant != q.Actor["tenantId"] || audience != a.auth.Audience || a.auth.Issuer == "" || source == "" || len(source) > 256 || len(entries) == 0 || len(entries) > 1000 {
		return 0, forbidden
	}
	seen := map[string]bool{}
	for _, entry := range entries {
		if entry.ExternalID == "" || seen[entry.ExternalID] || strings.TrimSpace(entry.ExternalID) != entry.ExternalID || !directoryName.MatchString(entry.UserName) {
			return 0, ErrConflict
		}
		seen[entry.ExternalID] = true
	}
	count := 0
	err := a.transaction(ctx, func(tx Tx) error {
		count = 0
		// A concurrent replacement of the same snapshot must not silently merge.
		key := directoryKey(a.auth.Issuer, tenant, "source", source)
		marker, err := tx.Get(directory+"_sync", key)
		if err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
		next := revision(marker["version"]) + 1
		if err = tx.Save(directory+"_sync", key, next, Record{"version": next}); err != nil {
			return err
		}
		owned := map[string]Record{}
		if err := tx.Visit(directory, Query{Equal: map[string]string{"source": source, "tenant": tenant, "issuer": a.auth.Issuer}}, func(row Record) bool {
			if row["deleted"] != true {
				owned[text(row, "externalId")] = row
			}
			return true
		}); err != nil {
			return err
		}
		apply := func(e DirectoryEntry, row Record) error {
			cmd := DirectoryCommand{Operation: "create", ExternalID: e.ExternalID, UserName: e.UserName, Actor: q.Actor, Grants: q.Grants, Active: e.Active}
			if row != nil {
				if row["userName"] != e.UserName {
					return ErrConflict
				}
				if row["active"] == e.Active {
					return nil
				}
				cmd.Operation, cmd.ID, cmd.Match = "activate", text(row, "id"), directoryVersion(row)
			}
			count++
			var rows []Record
			var total int
			return a.applyDirectory(tx, cmd, tenant, source, &rows, &total)
		}
		for _, e := range entries {
			if err := apply(e, owned[e.ExternalID]); err != nil {
				return err
			}
		}
		for id, row := range owned {
			if !seen[id] {
				if err := apply(DirectoryEntry{ExternalID: id, UserName: text(row, "userName")}, row); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return count, nil
}
