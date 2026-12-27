package scaffold

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

// Offline, immutable configuration revisions. Operators distribute the
// registry to the server and a distinct, one-time secret to its client.
type machineKey struct {
	Digest      string   `json:"digest"`
	Permissions []string `json:"permissions"`
	Expires     int64    `json:"expires"`
	SigningKey  string   `json:"signingKey,omitempty"`
}
type registry map[string]machineKey

var machineID = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,63}$`)
var machinePermission = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,63}:[A-Za-z][A-Za-z0-9_-]{0,63}$`)
var errRegistry = errors.New("expected a private API key registry with explicit permissions")

const registryLimit = 96000

func validPermissions(scopes []string) bool {
	if len(scopes) == 0 || len(scopes) > 128 {
		return false
	}
	for i, p := range scopes {
		if !machinePermission.MatchString(p) || slices.Contains(scopes[:i], p) {
			return false
		}
	}
	return true
}

func openRegistry(file string) (registry, error) {
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return nil, errRegistry
	}
	f, err := os.Open(file)
	if err != nil {
		return nil, errRegistry
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, errRegistry
	}
	raw, err := io.ReadAll(io.LimitReader(f, registryLimit+1))
	defer clear(raw)
	var keys registry
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err != nil || len(raw) > registryLimit || schema.CheckJSON(raw) != nil || d.Decode(&keys) != nil || keys == nil {
		return nil, errRegistry
	}
	for id, k := range keys {
		digest, err := hex.DecodeString(k.Digest)
		if !machineID.MatchString(id) || err != nil || len(digest) != 32 || strings.ToLower(k.Digest) != k.Digest || k.Expires <= 0 || k.SigningKey != "" && len(k.SigningKey) < 32 || !validPermissions(k.Permissions) {
			return nil, errRegistry
		}
	}
	return keys, nil
}

func manageKeys(args []string, out io.Writer) error {
	if len(args) < 1 {
		return errors.New("expected issue, list or revoke")
	}
	op, rest := args[0], args[1:]
	id := ""
	switch op {
	case "issue", "revoke":
		if len(rest) == 0 || !machineID.MatchString(rest[0]) {
			return errors.New("expected a credential ID")
		}
		id, rest = rest[0], rest[1:]
	case "list":
	default:
		return errors.New("expected issue, list or revoke")
	}
	var input, output, scopes string
	var ttl time.Duration
	var signed bool
	fs := flag.NewFlagSet("api-key", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.StringVar(&input, "input", "", "current private registry")
	if op != "list" {
		fs.StringVar(&output, "output", "", "new private directory")
	}
	if op == "issue" {
		fs.StringVar(&scopes, "permissions", "", "explicit permissions")
		fs.DurationVar(&ttl, "ttl", 0, "lifetime")
		fs.BoolVar(&signed, "signed", false, "require request signing")
	}
	if fs.Parse(rest) != nil || fs.NArg() != 0 || op != "issue" && input == "" || op != "list" && output == "" {
		return errors.New("invalid api-key options")
	}
	keys := registry{}
	if input != "" {
		var err error
		keys, err = openRegistry(input)
		if err != nil {
			return err
		}
	}
	if op == "list" {
		visible := []object{}
		for _, key := range slices.Sorted(maps.Keys(keys)) {
			k := keys[key]
			visible = append(visible, object{"id": key, "expires": k.Expires, "signed": k.SigningKey != "", "permissions": k.Permissions})
		}
		return json.NewEncoder(out).Encode(visible)
	}
	var client object
	if op == "issue" {
		permissions := strings.Split(scopes, ",")
		if !validPermissions(permissions) || ttl < time.Minute || ttl > 365*24*time.Hour {
			return errors.New("expected explicit scopes and lifetime between 1m and 8760h")
		}
		for name := range keys {
			if strings.EqualFold(id, name) {
				return errors.New("credential ID already in use")
			}
		}
		token := rand.Text() + rand.Text()
		k := machineKey{Digest: fmt.Sprintf("%x", sha256.Sum256([]byte(token))), Permissions: permissions, Expires: time.Now().Add(ttl).Unix()}
		client = object{"authorization": "ApiKey " + id + "." + token}
		if signed {
			k.SigningKey = rand.Text() + rand.Text()
			client["signingKey"] = k.SigningKey
		}
		keys[id] = k
	} else {
		if _, ok := keys[id]; !ok {
			return errors.New("unknown credential ID")
		}
		delete(keys, id)
	}
	data, err := json.Marshal(keys)
	defer clear(data)
	if err != nil || len(data) > registryLimit {
		return errRegistry
	}
	if err = os.Mkdir(output, 0700); err != nil {
		return errors.New("expected a new output directory")
	}
	dir, err := os.OpenRoot(output)
	if err != nil {
		return errors.New("cannot access output directory")
	}
	defer dir.Close()
	save := func(name string, raw []byte) error {
		f, err := dir.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = f.Write(raw)
		if err == nil {
			err = f.Sync()
		}
		return errors.Join(err, f.Close())
	}
	if client != nil {
		raw, err := json.Marshal(client)
		defer clear(raw)
		if err != nil || save("client.json", raw) != nil {
			return errors.New("could not write private client file. Discard this revision")
		}
	}
	if save("registry.json", data) != nil {
		return errors.New("could not write registry. Discard this revision")
	}
	return json.NewEncoder(out).Encode(object{"operation": op, "id": id, "credentials": len(keys)})
}
