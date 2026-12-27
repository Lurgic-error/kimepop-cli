package core

import (
	"context"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"net"
	"net/http"
	"slices"
	"strconv"
	"time"

	app "github.com/Lurgic-error/kimepop-cli/internal/application"
	"github.com/go-ldap/ldap/v3"
)

// LDAPConfig describes an operator-owned, read-only directory connection.
// Address is host:port. Only a verified TLS connection is permitted.
type LDAPConfig struct{ Mode, Address, BaseDN, BindDN, Password string }

var errDirectory = errors.New("directory synchronization failed")

func readLDAPS(ctx context.Context, c LDAPConfig, config *tls.Config) ([]app.DirectoryEntry, error) {
	host, port, err := net.SplitHostPort(c.Address)
	if err != nil || host == "" || port == "" || config == nil || config.InsecureSkipVerify || c.Password == "" || c.BindDN == "" || c.BaseDN == "" {
		return nil, errDirectory
	}
	if _, err := ldap.ParseDN(c.BaseDN); err != nil {
		return nil, errDirectory
	}
	filter := "(objectClass=inetOrgPerson)"
	attrs := []string{"entryUUID", "uid", "accountStatus"}
	switch c.Mode {
	case "ldap":
	case "ad":
		filter = "(&(objectCategory=person)(objectClass=user))"
		attrs = []string{"objectGUID", "sAMAccountName", "userAccountControl"}
	default:
		return nil, errDirectory
	}
	settings := config.Clone()
	settings.ServerName = host
	settings.MinVersion = max(tls.VersionTLS12, settings.MinVersion)
	dialer := tls.Dialer{Config: settings, NetDialer: &net.Dialer{Timeout: 5 * time.Second}}
	conn, err := dialer.DialContext(ctx, "tcp", c.Address)
	if err != nil {
		return nil, errDirectory
	}
	defer conn.Close()
	if conn.SetDeadline(time.Now().Add(20*time.Second)) != nil {
		return nil, errDirectory
	}
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	client := ldap.NewConn(conn, true)
	client.Start()
	defer client.Close()
	client.SetTimeout(10 * time.Second)
	if client.Bind(c.BindDN, c.Password) != nil {
		return nil, errDirectory
	}
	result, err := client.Search(ldap.NewSearchRequest(c.BaseDN, ldap.ScopeWholeSubtree, ldap.NeverDerefAliases, 1001, 10, false, filter, attrs, nil))
	if err != nil || len(result.Referrals) > 0 || len(result.Entries) == 0 || len(result.Entries) > 1000 {
		return nil, errDirectory
	}
	entries := make([]app.DirectoryEntry, 0, len(result.Entries))
	for _, entry := range result.Entries {
		for _, attr := range attrs {
			if len(entry.GetEqualFoldRawAttributeValues(attr)) != 1 {
				return nil, errDirectory
			}
		}
		id := entry.GetEqualFoldRawAttributeValue(attrs[0])
		state := entry.GetEqualFoldAttributeValue(attrs[2])
		row := app.DirectoryEntry{ExternalID: string(id), UserName: entry.GetEqualFoldAttributeValue(attrs[1])}
		if c.Mode == "ad" {
			flags, err := strconv.ParseUint(state, 10, 32)
			if err != nil || len(id) != 16 {
				return nil, errDirectory
			}
			row.ExternalID = fmt.Sprintf("%08x-%04x-%04x-%x-%x", binary.LittleEndian.Uint32(id[:4]), binary.LittleEndian.Uint16(id[4:6]), binary.LittleEndian.Uint16(id[6:8]), id[8:10], id[10:])
			row.Active = flags&2 == 0
		} else {
			if _, err := uuid.Parse(row.ExternalID); err != nil || len(id) != 36 {
				return nil, errDirectory
			}
			switch state {
			case "active":
				row.Active = true
			case "disabled":
			default:
				return nil, errDirectory
			}
		}
		entries = append(entries, row)
	}
	return entries, nil
}

type DirectoryRepository interface {
	Repository
	app.Revocations
	EnterpriseScope(string, string) bool
}

// SyncLDAP checks the credential both before reading and after network I/O.
// No remote operation is performed inside a database transaction.
func SyncLDAP(ctx context.Context, db DirectoryRepository, auth Auth, raw string, c LDAPConfig, config *tls.Config) (int, error) {
	if db == nil || auth.Dev || auth.Authority == nil || auth.DirectoryClient == "" || !db.EnterpriseScope(auth.Authority.Scope()) {
		return 0, errDirectory
	}
	auth.Revocations = db
	r, err := http.NewRequestWithContext(ctx, http.MethodPost, "/directory-sync", nil)
	if err != nil {
		return 0, errDirectory
	}
	r.Header.Set("Authorization", "Bearer "+raw)
	authorize := func() (app.DirectoryCommand, error) {
		actor, grants, err := principal(auth, r)
		if err != nil || actor["userId"] != auth.DirectoryClient || actor["principalType"] != "service" || !slices.Contains(grants, "directory:write") || !slices.Contains(grants, "directory:sync") {
			return app.DirectoryCommand{}, errDirectory
		}
		return app.DirectoryCommand{Actor: actor, Grants: grants}, nil
	}
	if _, err := authorize(); err != nil {
		return 0, err
	}
	rows, err := readLDAPS(ctx, c, config)
	if err != nil {
		return 0, err
	}
	q, err := authorize()
	if err != nil {
		return 0, err
	}
	source := app.Tag([]string{"kp-directory-source-v1", c.Mode, c.Address, c.BaseDN})
	return app.New(db, nil, auth).SyncDirectory(ctx, q, source, rows)
}
