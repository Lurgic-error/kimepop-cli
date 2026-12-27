package core

import (
	"crypto/ed25519"
	"crypto/tls"
	"crypto/x509"
	"encoding/asn1"
	"encoding/base64"
	"encoding/json"
	"github.com/Lurgic-error/kimepop-cli/internal/identity"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
	"github.com/golang-jwt/jwt/v5"
	"io"
	"net/http/httptest"
	"testing"
	"time"
)

// Synthetic LDAPS server, one successful bind and a single search response.
func TestDirectoryAdapters(t *testing.T) {
	testCert := httptest.NewTLSServer(nil)
	cert := testCert.TLS.Certificates[0]
	roots := x509.NewCertPool()
	roots.AddCert(testCert.Certificate())
	testCert.Close()
	config := &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS13}
	tlv := func(tag byte, fields ...[]byte) []byte {
		var body []byte
		for _, f := range fields {
			body = append(body, f...)
		}
		b, _ := asn1.Marshal(body)
		b[0] = tag
		return b
	}
	attr := func(name, value string) []byte { return tlv(48, tlv(4, []byte(name)), tlv(49, tlv(4, []byte(value)))) }
	for _, tc := range []struct {
		mode, id, name, status string
		active, valid          bool
	}{
		{"ldap", "entryUUID", "uid", "active", true, true},
		{"ldap", "entryUUID", "uid", "disabled", false, true},
		{"ldap", "entryUUID", "uid", "unknown", false, false},
		{"ad", "objectGUID", "sAMAccountName", "512", true, true},
		{"ad", "objectGUID", "sAMAccountName", "514", false, true},
		{"ad", "objectGUID", "sAMAccountName", "bad", false, false},
	} {
		ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{cert}})
		if err != nil {
			t.Fatal(err)
		}
		cfg := LDAPConfig{Mode: tc.mode, Address: ln.Addr().String(), BaseDN: "ou=sales,dc=example,dc=org", BindDN: "cn=reader,dc=example,dc=org", Password: "synthetic"}
		done := make(chan struct{})
		go func() {
			defer close(done)
			c, err := ln.Accept()
			if err != nil {
				return
			}
			defer c.Close()
			c.SetDeadline(time.Now().Add(4 * time.Second))
			for i := byte(1); i <= 2; i++ {
				h := make([]byte, 2)
				if _, err := io.ReadFull(c, h); err != nil {
					return
				}
				size := int(h[1])
				if size > 127 {
					length := make([]byte, size-128)
					if _, err := io.ReadFull(c, length); err != nil {
						return
					}
					size = 0
					for _, n := range length {
						size = size*256 + int(n)
					}
				}
				body := make([]byte, size)
				if _, err := io.ReadFull(c, body); err != nil {
					return
				}
				if len(body) < 4 || body[2] != i || body[3] != map[byte]byte{1: 96, 2: 99}[i] {
					t.Error("unexpected protocol operation")
					return
				}
				send := func(message []byte) { c.Write(tlv(48, body[:3], message)) }
				result := []byte{10, 1, 0, 4, 0, 4, 0}
				if i == 1 {
					send(tlv(97, result))
					continue
				}
				id, status := "00112233-4455-6677-8899-aabbccddeeff", "accountStatus"
				if tc.mode == "ad" {
					id, status = "\x33\x22\x11\x00\x55\x44\x77\x66\x88\x99\xaa\xbb\xcc\xdd\xee\xff", "userAccountControl"
				}
				send(tlv(100, tlv(4, []byte("uid=demo,"+cfg.BaseDN)), tlv(48, attr(tc.id, id), attr(tc.name, "demo"), attr(status, tc.status))))
				send(tlv(101, result))
			}
		}()
		db, err := store.Open(t.Context(), "sqlite", ":memory:", nil, store.WithScope("north", "sales"), store.WithOutbox)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		pub, priv, _ := ed25519.GenerateKey(nil)
		raw, _ := json.Marshal(map[string]string{"one": base64.RawURLEncoding.EncodeToString(pub)})
		authority, err := identity.NewAuthority("issuer", "sales", "north", "sync", "reader", raw)
		if err != nil {
			t.Fatal(err)
		}
		auth := Auth{Issuer: "issuer", Audience: "sales", Authority: authority, DirectoryClient: "reader", Revocations: db}
		sign := func(grants []string) string {
			now := time.Now().Unix()
			token := jwt.NewWithClaims(jwt.SigningMethodEdDSA, jwt.MapClaims{"iss": "issuer", "aud": "sales", "principalType": "service", "sub": "reader", "tenantId": "north", "purpose": "sync", "iat": now - 10, "exp": now + 120, "jti": "fixture", "permissions": grants})
			token.Header["kid"] = "one"
			signed, err := token.SignedString(priv)
			if err != nil {
				t.Fatal(err)
			}
			return signed
		}
		if _, err := SyncLDAP(t.Context(), db, auth, sign([]string{"directory:write"}), cfg, config); err == nil {
			t.Fatal("missing synchronization grant")
		}
		n, err := SyncLDAP(t.Context(), db, auth, sign([]string{"directory:write", "directory:sync"}), cfg, config)
		ln.Close()
		<-done
		if (err == nil) != tc.valid || tc.valid && n != 1 {
			t.Fatal(tc.mode, tc.status, err)
		}
		var count int
		if err := db.QueryRow("SELECT count(*) FROM kp_records WHERE module='_kp_directory'").Scan(&count); err != nil || count != n {
			t.Fatal("unexpected sync count", count, err)
		}
		if tc.valid {
			var user string
			var row struct {
				ExternalID, UserName string
				Active               bool
			}
			if err := db.QueryRow("SELECT data FROM kp_records WHERE module='_kp_directory'").Scan(&user); err != nil || json.Unmarshal([]byte(user), &row) != nil || row.ExternalID != "00112233-4455-6677-8899-aabbccddeeff" || row.UserName != "demo" || row.Active != tc.active {
				t.Fatal("invalid identity mapping", err)
			}
		}
	}
}
