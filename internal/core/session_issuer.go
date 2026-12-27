package core

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

// A token can require confirmation but cannot choose its destination. Only
// the operator's issuer origin or the private console socket are trusted.
var issuerPrefix = regexp.MustCompile(`^/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$`)

func localScope(auth Auth, claims Record) bool {
	return claims["kpSession"] == true && claims["kpTenant"] == auth.SessionTenant && claims["kpPurpose"] == auth.SessionPurpose
}

func confirmIssuer(ctx context.Context, auth Auth, raw string, claims Record, grants []string) (Record, []string, error) {
	bound := claims["kpSession"] == true
	origin, socket := os.Getenv("KIMEPOP_IAM_ORIGIN"), os.Getenv("KIMEPOP_CONSOLE_IAM")
	if !bound && origin == "" && socket == "" {
		return auth.Snapshot(claims), grants, nil
	}
	sid, _ := claims["sid"].(string)
	uid, _ := claims["userId"].(string)
	if uid == "" || strings.TrimSpace(auth.Issuer) == "" || strings.TrimSpace(auth.Audience) == "" ||
		bound && (sid == "" || claims["kpTenant"] != os.Getenv("TENANT_ID") || claims["kpPurpose"] != os.Getenv("SERVICE_PURPOSE")) {
		return nil, nil, unauthenticated
	}
	tr := &http.Transport{DisableKeepAlives: true, DisableCompression: true}
	defer tr.CloseIdleConnections()
	address := "http://localhost/session"
	if socket != "" {
		if origin != "" || !filepath.IsAbs(socket) {
			return nil, nil, unauthenticated
		}
		tr.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", socket)
		}
	} else {
		u, err := url.Parse(origin)
		if err != nil || u.User != nil || u.Hostname() == "" || origin != u.Scheme+"://"+u.Host ||
			(u.Scheme != "https" && !(u.Scheme == "http" && u.Hostname() == "127.0.0.1" && u.Port() != "")) {
			return nil, nil, unauthenticated
		}
		prefix := os.Getenv("KIMEPOP_IAM_PREFIX")
		if prefix == "" {
			prefix = "/api/v1"
		}
		if !issuerPrefix.MatchString(prefix) {
			return nil, nil, unauthenticated
		}
		address = origin + prefix + "/auth/me"
	}
	client := http.Client{Transport: tr, Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, nil, unauthenticated
	}
	req.Header.Set("Authorization", "Bearer "+raw)
	req.Header.Set("Accept", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return nil, nil, unauthenticated
	}
	defer res.Body.Close()
	if socket != "" && !bound && res.StatusCode == http.StatusNoContent {
		return auth.Snapshot(claims), grants, nil
	}
	if res.StatusCode != http.StatusOK {
		return nil, nil, unauthenticated
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 65537))
	var response struct {
		Success bool
		Data    struct {
			User        Record
			Permissions []string
		}
	}
	if err != nil || len(body) > 65536 || json.Unmarshal(body, &response) != nil || !response.Success || response.Data.User["userId"] != uid || response.Data.Permissions == nil {
		return nil, nil, unauthenticated
	}
	var confirmed []string
	for _, g := range grants {
		if slices.Contains(response.Data.Permissions, g) {
			confirmed = append(confirmed, g)
		}
	}
	return auth.Snapshot(response.Data.User), confirmed, nil
}
