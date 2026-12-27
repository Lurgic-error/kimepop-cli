package identity

import (
	"context"
	"testing"
)

type offlineKeys struct{}

func (offlineKeys) Key(context.Context, string) (any, error) { return nil, errInvalidToken }

func TestKeyProviderConfiguration(t *testing.T) {
	if _, err := NewProviderAuthority("provider", "service", "tenant", "purpose", "", nil); err == nil {
		t.Fatal("missing provider")
	}
	for i := range 4 {
		cfg := []string{"provider", "service", "tenant", "purpose"}
		cfg[i] = " "
		if _, err := NewProviderAuthority(cfg[0], cfg[1], cfg[2], cfg[3], "", offlineKeys{}); err == nil {
			t.Fatal("missing required scope", i)
		}
	}
}
