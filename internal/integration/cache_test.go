package integration

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestIsolatedCache(t *testing.T) {
	ctx := t.Context()
	at := time.Now()
	var calls atomic.Int32
	c := Cache{Storage: NewMemory(8), Now: func() time.Time { return at }}
	key := Key{Tenant: "east", Subject: "user", Scope: "read_1", Kind: "query", Resource: "orders", Selector: "A"}
	load := func(context.Context) ([]byte, error) {
		n := calls.Add(1)
		time.Sleep(time.Millisecond)
		return []byte(fmt.Sprint(n)), nil
	}
	run := func(k Key, bypass bool) string {
		b, err := c.Fetch(ctx, k, time.Minute, bypass, load)
		if err != nil {
			t.Error(err)
			return ""
		}
		s := string(b)
		b[0] = 'x'
		return s
	}
	var wg sync.WaitGroup
	for range 20 {
		wg.Go(func() {
			if run(key, false) != "1" {
				t.Error("stampede")
			}
		})
	}
	wg.Wait()
	if calls.Load() != 1 || run(key, false) != "1" || run(key, true) != "2" || run(key, false) != "1" {
		t.Fatal("bypass")
	}
	for _, edit := range []func(*Key){func(k *Key) { k.Scope = "new" }, func(k *Key) { k.Tenant = "west" }, func(k *Key) { k.Subject = "bob" }, func(k *Key) { k.Kind = "record" }, func(k *Key) { k.Kind = "reference" }} {
		other := key
		edit(&other)
		if run(other, false) == "1" {
			t.Fatal("leak")
		}
	}
	if err := c.AfterCommit(ctx, key, errors.New("rolled back")); err == nil || run(key, false) != "1" {
		t.Fatal("rollback")
	}
	if err := c.AfterCommit(ctx, key, nil); err != nil || run(key, false) == "1" {
		t.Fatal("stale")
	}
	at = at.Add(2 * time.Minute)
	if err := c.Warm(ctx, key, time.Minute, load); err != nil || run(key, false) != "9" {
		t.Fatal("expiry", err, calls.Load())
	}
	if err := c.Invalidate(ctx, "west", key); err == nil {
		t.Fatal("foreign event")
	}
	if err := c.Invalidate(ctx, "east", key); err != nil {
		t.Fatal(err)
	}
	miss := func(context.Context) ([]byte, error) { calls.Add(1); return nil, ErrAbsent }
	for range 2 {
		if _, err := c.Fetch(ctx, key, time.Minute, false, miss); !errors.Is(err, ErrAbsent) {
			t.Fatal(err)
		}
	}
	if calls.Load() != 10 || c.Metrics().Hits == 0 || c.Metrics().Misses == 0 {
		t.Fatal(calls.Load(), c.Metrics())
	}
}
func TestConcurrentInvalidation(t *testing.T) {
	ctx := t.Context()
	c := Cache{Storage: NewMemory(3)}
	k := Key{Tenant: "east", Subject: "s", Scope: "version", Kind: "record", Resource: "orders", Selector: "42"}
	_, err := c.Fetch(ctx, k, time.Hour, false, func(ctx context.Context) ([]byte, error) {
		return []byte("old"), c.Invalidate(ctx, k.Tenant, k)
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := c.Fetch(ctx, k, time.Hour, false, func(context.Context) ([]byte, error) { return []byte("new"), nil })
	if err != nil || string(got) != "new" {
		t.Fatal("stale after invalidation")
	}
}
