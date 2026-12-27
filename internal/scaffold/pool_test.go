package scaffold

import (
	"strings"
	"testing"

	"github.com/Lurgic-error/kimepop-cli/internal/core"
	"github.com/Lurgic-error/kimepop-cli/internal/store"
)

func TestPoolMetrics(t *testing.T) {
	t.Setenv("METRICS_ENABLED", "true")
	db, err := store.Open(t.Context(), "sqlite", ":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	api := assetAPI{t, core.Handler(db, nil, core.Auth{Dev: true}, nil)}
	body := api.call("GET", "/metrics", "", nil, 200).Body.String()
	for _, token := range []string{"kimepop_db_connections_max 1", "kimepop_db_connections_open 1", "kimepop_db_connections_in_use 0", "kimepop_db_wait_total 0"} {
		if !strings.Contains(body, token) {
			t.Error(token)
		}
	}
}
