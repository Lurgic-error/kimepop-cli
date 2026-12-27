package gui

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/scaffold"
)

func TestDesignerCLIReference(t *testing.T) {
	const host = "127.0.0.1:4689"
	const origin = "http://" + host
	h := handler(host)
	post := func(body, from string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", origin+"/cli-reference", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", from)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	w := post(`"go"`, origin)
	var got map[string]string
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil || len(got) != 7 || got["runtime"] != "go" || got["version"] == "" {
		t.Fatalf("guide metadata status %d fields %d", w.Code, len(got))
	}
	for name, argv := range map[string][]string{"fields": {"field-types"}, "schema": {"spec-schema"}, "bash": {"completion", "bash"}, "fish": {"completion", "fish"}, "zsh": {"completion", "zsh"}} {
		var output bytes.Buffer
		if err := scaffold.Run(argv, &output); err != nil || output.String() != got[name] {
			t.Fatalf("CLI reference %s differs from metadata", name)
		}
	}
	for _, trial := range []struct {
		body, from string
		want       int
	}{
		{`"node"`, origin, 422}, {`["go"]`, origin, 400}, {`"go" "go"`, origin, 400}, {`"go"`, "https://elsewhere.invalid", 403}, {strings.Repeat(" ", 256), origin, 413},
	} {
		if got := post(trial.body, trial.from).Code; got != trial.want {
			t.Errorf("guide request status %d, want %d", got, trial.want)
		}
	}
}
