package application

import (
	"context"
	"crypto/rand"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
)

const directory = "_kp_directory"

var directoryName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+@-]{0,253}$`)

type DirectoryCommand struct {
	Operation, ID, ExternalID, UserName, Match string
	Active                                     bool
	Offset, Limit                              int
	Actor                                      Record
	Grants                                     []string
}

func directoryKey(issuer, tenant, field, value string) string {
	return Tag([]string{"kp-directory-v1", issuer, tenant, field, value})
}

// Recheck every human principal against the local directory. Service
// credentials are verified separately against the authority's allowlist.
func (auth Auth) DirectoryIdentity(ctx context.Context, claims Record) (string, error) {
	repo, ok := auth.Revocations.(Repository)
	if !ok {
		return "", forbidden
	}
	subject := text(claims, "userId")
	tenant := text(claims, "tenantId")
	var id string
	err := repo.Transaction(ctx, func(tx Tx) error {
		link, err := tx.Get(directory+"_index", directoryKey(auth.Issuer, tenant, "external", subject))
		if err != nil {
			return forbidden
		}
		id = text(link, "id")
		user, err := tx.Get(directory, id)
		issued, _ := claims["iat"].(float64)
		cutoff, _ := user["cutoff"].(float64)
		if err != nil || id == "" || user["active"] != true || user["deleted"] == true || user["externalId"] != subject || user["tenant"] != tenant || user["issuer"] != auth.Issuer || int64(issued) <= int64(cutoff) {
			return forbidden
		}
		return nil
	})
	return id, err
}

func directoryVersion(row Record) string { return fmt.Sprintf(`W/"%d"`, revision(row["version"])) }
func directoryView(row Record) Record {
	return Record{"id": row["id"], "externalId": row["externalId"], "userName": row["userName"], "active": row["active"], "meta": Record{"version": directoryVersion(row), "resourceType": "User", "created": row["created"], "lastModified": row["modified"]}}
}

func (a Service) Directory(ctx context.Context, q DirectoryCommand) ([]Record, int, error) {
	client := a.auth.DirectoryClient
	tenant := text(q.Actor, "tenantId")
	permission := "directory:write"
	if q.Operation == "list" || q.Operation == "read" {
		permission = "directory:read"
	}
	if client == "" || tenant == "" || a.auth.Authority == nil || text(q.Actor, "userId") != client || q.Actor["principalType"] != "service" || !slices.Contains(q.Grants, permission) {
		return nil, 0, forbidden
	}
	var rows []Record
	total := 0
	err := a.transaction(ctx, func(tx Tx) error {
		rows, total = []Record{}, 0
		return a.applyDirectory(tx, q, tenant, "", &rows, &total)
	})
	if err != nil {
		return nil, 0, err
	}
	return rows, total, nil
}

func (a Service) applyDirectory(tx Tx, q DirectoryCommand, tenant, source string, rows *[]Record, total *int) error {
	client := a.auth.DirectoryClient
	visible := func(u Record) bool {
		return u["tenant"] == tenant && u["issuer"] == a.auth.Issuer && u["deleted"] != true
	}
	if q.Operation == "list" {
		if q.Offset < 0 || q.Limit < 0 || q.Limit > 100 {
			return bad("Invalid page")
		}
		return tx.Visit(directory, Query{}, func(u Record) bool {
			if !visible(u) || q.ExternalID != "" && q.ExternalID != u["externalId"] || q.UserName != "" && !strings.EqualFold(q.UserName, text(u, "userName")) {
				return true
			}
			if *total >= q.Offset && len(*rows) < q.Limit {
				*rows = append(*rows, directoryView(u))
			}
			*total++
			return true
		})
	}
	now := time.Now().UTC()
	stamp := now.Format(time.RFC3339Nano)
	id := q.ID
	var user Record
	version := 1
	event := "DIRECTORY_PROVISIONED"
	if q.Operation == "create" {
		if !directoryName.MatchString(q.UserName) || len(q.ExternalID) > 256 || strings.TrimSpace(q.ExternalID) != q.ExternalID || q.ExternalID == "" {
			return bad("Invalid directory identity")
		}
		id = rand.Text()
		for field, value := range map[string]string{"external": q.ExternalID, "username": strings.ToLower(q.UserName)} {
			if err := tx.Save(directory+"_index", directoryKey(a.auth.Issuer, tenant, field, value), 1, Record{"version": 1, "id": id}); err != nil {
				return err
			}
		}
		user = Record{"id": id, "externalId": q.ExternalID, "userName": q.UserName, "tenant": tenant, "issuer": a.auth.Issuer, "created": stamp}
		if source != "" {
			user["source"] = source
		}
	} else {
		var err error
		user, err = tx.Get(directory, id)
		if err != nil {
			return err
		}
		if !visible(user) {
			return ErrNotFound
		}
		if q.Match != "" && q.Match != "*" && q.Match != directoryVersion(user) {
			return Problem{Code: "PRECONDITION_FAILED"}
		}
		if user["source"] != nil && user["source"] != source && q.Operation != "read" {
			return forbidden
		}
		switch q.Operation {
		case "read":
			*rows = append(*rows, directoryView(user))
			*total = 1
			return nil
		case "replace":
			if q.ExternalID != user["externalId"] || q.UserName != user["userName"] {
				return bad("Identity is immutable")
			}
		case "activate":
		case "remove":
			user["deleted"] = true
		default:
			return forbidden
		}
		version = revision(user["version"]) + 1
		event = "DIRECTORY_UPDATED"
		if user["active"] == false && q.Active {
			user["cutoff"] = now.Unix()
		}
	}
	active := q.Active && q.Operation != "remove"
	if !active {
		user["cutoff"] = now.Unix()
		event = "DIRECTORY_DISABLED"
	}
	if q.Operation == "remove" {
		event = "DIRECTORY_DEPROVISIONED"
	}
	user["version"], user["active"], user["modified"] = version, active, stamp
	if err := tx.Save(directory, id, version, user); err != nil {
		return err
	}
	*rows = append(*rows, directoryView(user))
	*total = 1
	return tx.Audit(Event{Module: directory, ID: id, Version: version, EventName: event, OccurredAt: stamp, Actor: Record{"tenantId": tenant, "userId": client, "principalType": "service"}})
}
