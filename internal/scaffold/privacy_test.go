package scaffold

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
)

func TestPrivacyInventory(t *testing.T) {
	startProject(t)
	run(t, true, "m", "casefile")
	write(t, "internal/modules/casefile/casefile.spec.json", `{"name":"casefile","fields":{"number":"integer","contactEmail":{"type":"email","example":"authored@example.org"},"note":{"type":"string","classification":"confidential","writePermission":"casefile:editNote"},"secretHash":{"type":"string","internal":true},"branch":"string!"}}`)
	inventory := run(t, true, "privacy", "inventory")
	for _, expected := range []string{"casefile", "contactEmail", "suspected", "confidential", "secretHash", "internal", "casefile:editNote"} {
		if !strings.Contains(inventory, expected) {
			t.Error("missing", expected)
		}
	}
	if strings.Contains(inventory, "authored@example") {
		t.Fatal("sensitive example")
	}
	out := run(t, true, "privacy", "fixtures", "casefile", "--count", "3")
	var rows []object
	if json.Unmarshal([]byte(out), &rows) != nil || len(rows) != 3 || rows[0]["branch"] == rows[1]["branch"] || strings.Contains(out, "authored@") || strings.Contains(out, "secretHash") || strings.Contains(out, "note") {
		t.Fatal("unsafe fixtures")
	}
	run(t, false, "privacy", "fixtures", "casefile", "--count", "10001")
	run(t, false, "privacy", "inventory", "missing")
	write(t, "data.json", `[{"branch":"raw","contactEmail":"private@example.org","secretHash":"private","unknown":"private"},{"branch":"raw","contactEmail":"private@example.org"}]`)
	args := []string{"privacy", "pseudonymize", "casefile", "--input", "data.json"}
	t.Setenv("KIMEPOP_PSEUDONYM_KEY", "")
	run(t, false, args...)
	key := make([]byte, 32)
	rand.Read(key)
	t.Setenv("KIMEPOP_PSEUDONYM_KEY", base64.StdEncoding.EncodeToString(key))
	out = run(t, true, args...)
	rows = nil
	if json.Unmarshal([]byte(out), &rows) != nil || len(rows) != 2 || len(rows[0]) != 2 || rows[0]["branch"] == nil || rows[0]["contactEmail"] != rows[1]["contactEmail"] || strings.Contains(out, "private") || strings.Contains(out, "raw") {
		t.Fatal("unredacted output")
	}
	rand.Read(key)
	t.Setenv("KIMEPOP_PSEUDONYM_KEY", base64.StdEncoding.EncodeToString(key))
	if out == run(t, true, args...) {
		t.Fatal("ignored key rotation")
	}
	write(t, "data.json", `[{"branch":"private","branch":"other"}]`)
	run(t, false, args...)
}

func privacyProject(t *testing.T) {
	t.Helper()
	startProject(t)
	run(t, true, "m", "survey")
	write(t, "internal/modules/survey/survey.spec.json", `{"name":"survey","fields":{"member":"string!","district":{"type":"enum","values":["north","south"]},"active":"boolean","memo":"string","secretHash":{"type":"string","internal":true}}}`)
}

func TestPrivacyDiscovery(t *testing.T) {
	privacyProject(t)
	write(t, "rows.json", `[{"memo":"write to private@example.invalid","secretHash":"Bearer abcdefghijklmnop12345","unknown@example.invalid":"example"},{"memo":["+255 700 123 456"]}]`)
	args := []string{"privacy", "discover", "survey", "--input", "rows.json"}
	out := run(t, true, args...)
	for _, s := range []string{"memo", "email", "phone", "secretHash", "credential"} {
		if !strings.Contains(out, s) {
			t.Error("missing", s)
		}
	}
	for _, s := range []string{"example", "255", "abcdef", "private"} {
		if strings.Contains(out, s) {
			t.Fatal("disclosed sample")
		}
	}
	for _, s := range []string{`[null]`, `[{"memo":2,"Memo":1}]`, `null`, `[{}]{}`} {
		write(t, "rows.json", s)
		run(t, false, args...)
	}
}

func TestAnonymousCounts(t *testing.T) {
	privacyProject(t)
	rows := `[{"member":"a","district":"north","memo":"private"},{"member":"b","district":"north"},{"member":"c","district":"north"},{"member":"d","district":"north"},{"member":"e","district":"north"},` + strings.Repeat(`{"member":"f","district":"south"},`, 6) + `{"member":"g","district":"south"}]`
	write(t, "rows.json", rows)
	args := []string{"privacy", "anonymize", "survey", "--input", "rows.json", "--group", "district", "--subject", "member"}
	out := run(t, true, args...)
	if strings.TrimSpace(out) != `[{"count":5,"district":"north"}]` {
		t.Fatal("bad grouping or raw values")
	}
	if strings.TrimSpace(run(t, true, append(args, "--minimum", "6")...)) != "[]" {
		t.Fatal("small cohort released")
	}
	for _, bad := range [][]string{{"--group", "memo"}, {"--group", "secretHash"}, {"--subject", "secretHash"}, {"--subject", "district"}, {"--minimum", "1"}, {"--minimum", "10001"}} {
		run(t, false, append(args, bad...)...)
	}
	for _, s := range []string{`[{"district":"north"}]`, `[{"member":"a","district":"unlisted"}]`, `[{"member":"a","district":"north"},{"member":"a","district":"south"}]`} {
		write(t, "rows.json", s)
		run(t, false, args...)
	}
}

func TestProcessingRegister(t *testing.T) {
	privacyProject(t)
	const register = `[{"owner":"finance","purpose":"reconciliation","basis":"contract","subjects":["clients"],"recipients":["finance"],"retentionDays":90,"fields":["member","district","memo","secretHash","active"]}]`
	args := []string{"privacy", "register", "survey", "--input", "register.json"}
	write(t, "register.json", register)
	out := run(t, true, args...)
	for _, s := range []string{"finance", "reconciliation", "survey", "contract", "90", "clients", "secretHash", "internal"} {
		if !strings.Contains(out, s) {
			t.Error("missing", s)
		}
	}
	for _, s := range []string{`[]`, strings.Replace(register, "90", "-1", 1), strings.Replace(register, "memo", "unknown", 1), `[{}]`, strings.Replace(register, `"memo",`, "", 1), strings.Replace(register, "contract", "", 1), strings.Replace(register, "basis", "bad", 1)} {
		write(t, "register.json", s)
		run(t, false, args...)
	}
}

func TestAnonymousRelease(t *testing.T) {
	privacyProject(t)
	args := []string{"privacy", "release", "survey", "--subject", "member", "--group", "district,active", "--input", "rows.json"}
	input := `[{"member":"x","district":"south","active":true},{"member":"a","district":"north","active":false,"memo":"private","secretHash":"credential"},{"member":"b","district":"north","active":false},{"member":"c","district":"north","active":false},{"member":"d","district":"north","active":false},{"member":"e","district":"north","active":false},{"member":"e","district":"north","active":false},{"member":"f","district":"north","active":true}]`
	write(t, "rows.json", input)
	want := "[" + strings.TrimSuffix(strings.Repeat(`{"active":false,"district":"north"},`, 5), ",") + "]"
	if got := strings.TrimSpace(run(t, true, args...)); got != want {
		t.Fatal("wrong release or leaked fields")
	}
	if got := strings.TrimSpace(run(t, true, append(args, "--minimum", "6")...)); got != "[]" {
		t.Fatal("counted a duplicate")
	}
	for _, group := range []string{"active,member", "memo", "secretHash", "district,district", "district,absent", "district,", "active,district,active"} {
		run(t, false, append(args, "--group", group)...)
	}
	for _, bad := range []string{strings.Replace(input, `"member":"x"`, `"member":"e"`, 1), strings.Replace(input, `"active":true`, `"active":null`, 1), strings.Replace(input, `"district":"south"`, `"district":"other"`, 1)} {
		write(t, "rows.json", bad)
		run(t, false, args...)
	}
}
