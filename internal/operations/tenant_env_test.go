package operations

import (
	"os"
	"path/filepath"
	"testing"
)

func TestIsolatedDeploymentEnvironment(t *testing.T) {
	t.Chdir(t.TempDir())
	t.Setenv("KIMEPOP_TENANT_MODE", "isolated")
	t.Setenv("KIMEPOP_TENANT_SENTINEL", "")
	t.Setenv("DATABASE_URL", "")
	for _, k := range []string{"JWT_SECRET_FILE", "DATABASE_URL_FILE", "KIMEPOP_VAULT_TOKEN_FILE", "KIMEPOP_FIELD_KEYS_FILE", "KIMEPOP_LDAP_PASSWORD_FILE"} {
		t.Setenv(k, "")
	}
	if err := os.WriteFile(".env", []byte("KIMEPOP_TENANT_SENTINEL=shared\nDATABASE_URL=./shared.db\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if LoadSecrets() == nil {
		t.Fatal("implicit shared database accepted")
	}
	file := filepath.Join(t.TempDir(), "owned.db")
	t.Setenv("DATABASE_URL", file)
	if LoadSecrets() != nil || os.Getenv("KIMEPOP_TENANT_SENTINEL") != "" || os.Getenv("DATABASE_URL") != file {
		t.Fatal("shared environment changed isolated deployment")
	}
}
