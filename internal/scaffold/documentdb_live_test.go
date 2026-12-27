//go:build sqlprofiles

package scaffold

import "testing"

// Run after the adapter tests have installed their disposable schemas.
func TestLiveDocumentHTTP(t *testing.T) {
	for _, engine := range []string{"sqlserver", "oracle"} {
		t.Run(engine, func(t *testing.T) { compareLiveNodeHTTP(t, engine) })
	}
}
