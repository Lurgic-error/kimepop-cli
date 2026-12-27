package core

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"
)

func TestNodeProxyLog(t *testing.T) {
	prev := slog.Default()
	t.Cleanup(func() { slog.SetDefault(prev) })
	for _, value := range []string{"", "false", "2", "127.0.0.0/8,::1/128", "TRUE", "true"} {
		var buf bytes.Buffer
		slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
		parseProxy(value)
		if strings.EqualFold(value, "true") {
			for _, text := range []string{"WARN", "TRUST_PROXY=true", "bypass"} {
				if !strings.Contains(buf.String(), text) {
					t.Errorf("missing %s", text)
				}
			}
		} else if buf.Len() != 0 {
			t.Errorf("unexpected warning for %q", value)
		}
	}
}
