package adapters

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/schema"
)

type iamLimit interface {
	ReserveLogin(context.Context, string, string, time.Time) (func(), error)
	ReserveRequests(context.Context, map[string]int, time.Time, time.Duration) (bool, error)
}

func TestDocumentIdentityCapabilities(t *testing.T) {
	for _, engine := range []string{"mysql", "mongodb", "oracle", "sqlserver", "unknown"} {
		for _, module := range []string{"users", "sessions", "roles", "products"} {
			m := schema.Module{IAM: true, Key: module}
			expected := (engine == "mongodb" || engine == "mysql") && module != "products"
			if (ValidateDocument(m, engine) == nil) != expected {
				t.Errorf("wrong %s %s identity capability", engine, module)
			}
			m.Enterprise = true
			if ValidateDocument(m, engine) == nil {
				t.Fatal("enterprise document access enabled")
			}
		}
	}
	if _, ok := any(Mongo{}).(iamLimit); !ok {
		t.Fatal("missing MongoDB budgets")
	}
}
func TestDocumentIdentityBudgets(t *testing.T) {
	db := ManagedSQL{numberFixture(t)}
	budget, ok := any(db).(iamLimit)
	if !ok {
		t.Fatal("missing MySQL budgets")
	}
	ctx := t.Context()
	start := time.Unix(1700000000, 0)
	consume := func(at time.Time, want bool) func() {
		t.Helper()
		f, err := budget.ReserveLogin(ctx, "network", "pair", at)
		if err != nil || (f != nil) != want {
			t.Fatalf("charge accepted=%v err=%v", f != nil, err)
		}
		return f
	}
	first := consume(start, true)
	for i := 1; i < 10; i++ {
		consume(start, true)
	}
	consume(start, false)
	next := start.Add(15 * time.Minute)
	current := consume(next, true)
	for i := 1; i < 10; i++ {
		consume(next, true)
	}
	first()
	current()
	current()
	consume(next, true)
	consume(next, false)
	other := db
	other.Scope = "other"
	if f, e := any(other).(iamLimit).ReserveLogin(ctx, "network", "pair", next); e != nil || f == nil {
		t.Fatal("scope not isolated")
	}
	charge := func(limits map[string]int, want bool) {
		t.Helper()
		yes, err := budget.ReserveRequests(ctx, limits, start, time.Minute)
		if err != nil || yes != want {
			t.Fatalf("all-or-nothing request charge accepted=%v err=%v", yes, err)
		}
	}
	charge(map[string]int{"user": 1}, true)
	charge(map[string]int{"endpoint": 1, "user": 1}, false)
	charge(map[string]int{"endpoint": 1}, true)
	var wg sync.WaitGroup
	result := make(chan bool, 12)
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			accepted, err := budget.ReserveRequests(ctx, map[string]int{"concurrent": 4}, start, time.Minute)
			if err != nil {
				t.Error(err)
			}
			result <- accepted
		}()
	}
	wg.Wait()
	close(result)
	n := 0
	for yes := range result {
		if yes {
			n++
		}
	}
	if n != 4 {
		t.Errorf("%d concurrent requests accepted", n)
	}
}
