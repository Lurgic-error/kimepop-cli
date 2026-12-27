package scaffold

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// This is the service-wide catalogue, not a token or role assignment.
// Bound serialized input without imposing a fixed number of owners.
const consumerCatalogueBytes = 1 << 20

var consumerGrantName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,62}:[A-Za-z][A-Za-z0-9_]{0,62}$`)
var reservedIssuerName = regexp.MustCompile(`^(users?|roles?|sessions?|auth|iam|admins?|constructor|prototype|hasownproperty|isprototypeof|propertyisenumerable|tostring|tolocalestring|valueof):`)

// ConsumerPermission applies the same boundary before export and on import.
func ConsumerPermission(g string) bool {
	return consumerGrantName.MatchString(g) && !reservedIssuerName.MatchString(strings.ToLower(g))
}

func (p *project) consumerGrants() error {
	dir := filepath.Join(p.root, ".kimepop")
	name := filepath.Join(dir, "consumer-permissions.json")
	stat, err := os.Lstat(name)
	if os.IsNotExist(err) {
		return nil
	}
	invalid := errors.New("use explicit resource:action consumer permissions without IAM or wildcards")
	folder, dirErr := os.Lstat(dir)
	if err != nil || dirErr != nil || !folder.IsDir() || !stat.Mode().IsRegular() || stat.Size() > consumerCatalogueBytes {
		return invalid
	}
	raw, err := os.ReadFile(name)
	if err != nil || len(raw) > consumerCatalogueBytes || json.Unmarshal(raw, &p.consumerPermissions) != nil || p.consumerPermissions == nil {
		return invalid
	}
	for _, g := range p.consumerPermissions {
		if !ConsumerPermission(g) {
			return invalid
		}
	}
	return nil
}
