package gui

import (
	"encoding/json"
	"testing"
)

func TestIssuerDatabaseInput(t *testing.T) {
	for _, c := range []struct {
		raw   string
		valid bool
	}{
		{`"mysql"`, true}, {`"mongodb"`, true}, {`"sqlite"`, true}, {`"postgres"`, true},
		{`"sqlserver"`, false}, {`"oracle"`, false}, {`"mariadb"`, false}, {`""`, false}, {`null`, false}, {`[]`, false}, {`{"name":"mysql"}`, false}} {
		var d design
		if ok := json.Unmarshal([]byte(`{"iamDatabase":`+c.raw+`}`), &d) == nil; ok != c.valid {
			t.Errorf("placement %s accepted=%v", c.raw, ok)
		}
	}
}

func TestIssuerDatabasePlacement(t *testing.T) {
	profiles := []string{"postgres", "mysql", "sqlite", "mongodb"}
	for _, runtime := range []string{"go", "node"} {
		for _, consumer := range profiles {
			d := design{Name: "inventory", Database: consumer, Runtime: runtime, IAM: "embedded"}
			plans, err := d.services()
			if err != nil || len(plans) != 1 || plans[0].Database != consumer || plans[0].IAM != "embedded" {
				t.Fatalf("invalid embedded IAM %s/%s", runtime, consumer)
			}
			for _, issuer := range profiles {
				d.IAMDatabase = issuerDatabase(issuer)
				for _, mode := range []string{"embedded", "none", ""} {
					d.IAM = mode
					if _, err := d.services(); err == nil {
						t.Fatalf("overrode %s database with IAM settings", mode)
					}
				}
				d.IAM = "standalone"
				plans, err := d.services()
				if err != nil || len(plans) != 2 || plans[0].Database != consumer || plans[0].IAM != "" || plans[1].Name != "identity" || plans[1].Database != issuer || plans[1].IAM != "embedded" || plans[1].Runtime != runtime {
					t.Fatalf("storage crossed services for %s, consumer %s and issuer %s", runtime, consumer, issuer)
				}
				for _, p := range plans {
					if p.IAMDatabase != "" || p.IAMRuntime != "" {
						t.Error("a service retained workspace settings")
					}
				}
			}
		}
	}
}

// Cross-runtime placement is explicit. An embedded issuer always belongs
// to its host service and receives no runtime or database override.
func TestStandaloneNodeIssuerChoice(t *testing.T) {
	for _, runtime := range []string{"go", "node"} {
		for _, mode := range []string{"standalone", "embedded", "none"} {
			var d design
			raw := `{"name":"catalog","runtime":"` + runtime + `","database":"sqlite","iam":"` + mode + `","iamRuntime":"node","modules":[]}`
			if err := json.Unmarshal([]byte(raw), &d); err != nil {
				t.Fatal(err)
			}
			if runtime != "go" || mode != "standalone" {
				if d.valid() {
					t.Fatalf("invalid runtime override %s %s", runtime, mode)
				}
				continue
			}
			if !d.valid() {
				t.Fatal("standalone Node issuer rejected")
			}
			for _, db := range []issuerDatabase{"", "postgres", "mysql", "mongodb", "sqlite"} {
				d.IAMDatabase = db
				plans, err := d.services()
				expected := string(db)
				if db == "" {
					expected = "mongodb"
				}
				if err != nil || len(plans) != 2 || plans[0].Runtime != "go" || plans[0].Database != "sqlite" || plans[0].IAMRuntime != "" ||
					plans[1].Runtime != "node" || plans[1].IAM != "embedded" || plans[1].Database != expected || plans[1].IAMRuntime != "" {
					t.Errorf("misrouted standalone Node issuer %q", db)
				}
			}
		}
	}
}
