package scaffold

import (
	"crypto/sha256"
	"os"
	"os/exec"
	"strings"
	"testing"
)

func priorOIDCStarter(t *testing.T, current string) string {
	t.Helper()
	start, end := strings.Index(current, "policyErr := core.LoadDiscoveryPolicy("), strings.Index(current, "auth := core.Auth{")
	if start < 0 || end < start {
		t.Fatal("missing live identity policy gate")
	}
	start = strings.LastIndex(current[:start], "\n") + 1
	return strings.Replace(current[:start]+current[end-1:], "auth.Authority, err = discoveryPolicy.Bind(source)", "auth.Authority = source.Authority", 1)
}

func TestLiveOIDCStarter(t *testing.T) {
	check := read(t, "../core/provider_live_test.go")
	t.Chdir(t.TempDir())
	run(t, true, "new", "pricing", "--enterprise", "--db", "sqlite")
	t.Chdir("pricing")
	run(t, true, "m", "price", "--fields", "name:string!")
	current := read(t, "main.go")
	mustContain(t, current, "LoadDiscoveryPolicy", "discoveryPolicy.ProviderClient()", "discoveryPolicy.Bind(source)", "transport = mutualTLS()")
	verify := func() {
		t.Helper()
		mustContain(t, read(t, "internal/core/provider_live.go"), "func LoadDiscoveryPolicy", "token_type_hint")
		mustContain(t, read(t, "internal/core/provider_transport.go"), "func providerTransport", "x509.NewCertPool()")
		if testing.Short() {
			return
		}
		const probe = "internal/core/oidc_fixture_test.go"
		write(t, probe, check)
		defer os.Remove(probe)
		cmd := exec.Command("go", "test", "-p=1", "-mod=readonly", "-count=1", "-run", "^TestLiveDiscovery(Access|PrivateCA|CAFile|HumanOnly)$", ".", "./internal/core")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("generated policy check: %v\n%s", err, out)
		}
	}
	verify()
	stock := strings.Replace(current, "discoveryPolicy.ProviderClient()", "nil", 1)
	write(t, "main.go", stock)
	if err := os.Remove("internal/core/provider_transport.go"); err != nil {
		t.Fatal(err)
	}
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") != current {
		t.Fatal("starter without private trust was not upgraded")
	}
	previous := priorOIDCStarter(t, stock)
	write(t, "main.go", previous)
	if err := os.Remove("internal/core/provider_live.go"); err != nil {
		t.Fatal(err)
	}
	run(t, true, "upgrade", "--dry-run")
	if read(t, "main.go") != previous {
		t.Fatal("preview wrote the startup file")
	}
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") != current {
		t.Fatal("approved starter was not refreshed")
	}
	verify()
	authored := previous + "\n// local launch options\n"
	write(t, "main.go", authored)
	run(t, true, "upgrade", "--allow-dirty")
	if read(t, "main.go") != authored {
		t.Fatal("edited startup was replaced")
	}
}

func TestLiveOIDCDocumentStarter(t *testing.T) {
	for _, db := range []string{"mongodb", "mysql"} {
		t.Run(db, func(t *testing.T) {
			t.Chdir(t.TempDir())
			run(t, true, "new", "pricing", "--db", db)
			t.Chdir("pricing")
			current := read(t, "main.go")
			previous := priorOIDCStarter(t, current)
			write(t, "main.go", previous)
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, "main.go") != current {
				t.Fatal("document starter missing incompatible profile check")
			}
		})
	}
}

// The shutdown status and discovery trust fixes shipped independently.
// Only untouched starter files may be replaced when upgrading either change.
func TestUpgradeDiscoveryShutdownCombinations(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "ledger", "--enterprise", "--db", "sqlite")
	t.Chdir("ledger")
	current := read(t, "main.go")
	const shutdown = "slog.Error(\"Shutdown\", \"error\", err)"
	previous := strings.Replace(current, shutdown+"\n\t\t\tos.Exit(1)", shutdown, 1)
	if previous == current {
		t.Fatal("expected explicit shutdown status")
	}
	// SQL services with a private provider CA also shipped with the original
	// trace transport. An upgrade must retain that provider trust boundary.
	beforeCollector := strings.NewReplacer(
		"\t\tcollector, certErr := telemetry.CollectorClient(os.Getenv(\"OTEL_EXPORTER_OTLP_CERTIFICATE\"))\n", "",
		"Client: collector}", "Client: http.DefaultClient}",
		" || certErr != nil", "",
	).Replace(current)
	if beforeCollector == current || !strings.Contains(beforeCollector, "discoveryPolicy.ProviderClient()") {
		t.Fatal("missing original trace transport with private provider trust")
	}
	for _, version := range []string{current, previous, beforeCollector} {
		stock := strings.Replace(version, "discoveryPolicy.ProviderClient()", "nil", 1)
		for _, starter := range []string{version, stock, priorOIDCStarter(t, stock)} {
			if starter == current {
				continue
			}
			authored := starter + "\n// application startup policy\n"
			write(t, "main.go", authored)
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, "main.go") != authored {
				t.Fatal("authored startup replaced")
			}
			write(t, "main.go", starter)
			run(t, true, "upgrade", "--allow-dirty")
			if read(t, "main.go") != current {
				t.Errorf("unrecognized complete starter %x", sha256.Sum256([]byte(strings.ReplaceAll(starter, "kimepop.local/ledger", source))))
			}
		}
	}
}
