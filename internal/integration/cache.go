package integration

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"
)

var ErrAbsent = errors.New("no record in current scope")

type Key struct {
	Tenant, Subject, Scope, Kind, Resource, Selector string
}

func (k Key) digest() (string, error) {
	if k.Tenant == "" || k.Subject == "" || k.Scope == "" || k.Resource == "" || k.Selector == "" || k.Kind != "query" && k.Kind != "reference" && k.Kind != "record" {
		return "", errState
	}
	b, err := json.Marshal(k)
	if err != nil || len(b) > 16384 {
		return "", errState
	}
	return fmt.Sprintf("kp:%x", sha256.Sum256(b)), nil
}

type Entry struct {
	Data    []byte
	Missing bool
	Until   time.Time
}
type Storage interface {
	Read(context.Context, string, time.Time) (Entry, bool, string, error)
	Write(context.Context, string, string, Entry, time.Duration) error
	Drop(context.Context, string) error
}
type memory struct {
	mu    sync.Mutex
	limit int
	epoch uint64
	data  map[string]Entry
}

func NewMemory(limit int) Storage {
	return &memory{limit: limit, data: map[string]Entry{}}
}
func (m *memory) Read(_ context.Context, key string, now time.Time) (Entry, bool, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	v, ok := m.data[key]
	v.Data = bytes.Clone(v.Data)
	return v, ok && v.Until.After(now), fmt.Sprint(m.epoch), nil
}
func (m *memory) Write(_ context.Context, key, epoch string, e Entry, _ time.Duration) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if fmt.Sprint(m.epoch) != epoch || m.limit < 1 {
		return nil
	}
	if len(m.data) >= m.limit {
		for k := range m.data {
			delete(m.data, k)
			break
		}
	}
	e.Data = bytes.Clone(e.Data)
	m.data[key] = e
	return nil
}
func (m *memory) Drop(_ context.Context, key string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.epoch++
	delete(m.data, key)
	return nil
}

type Cache struct {
	Storage      Storage
	Now          func() time.Time
	hits, misses atomic.Uint64
	locks        [128]chan struct{}
	once         sync.Once
}
type Metrics struct{ Hits, Misses uint64 }

func (c *Cache) Metrics() Metrics { return Metrics{c.hits.Load(), c.misses.Load()} }

type Loader func(context.Context) ([]byte, error)

func (c *Cache) Fetch(ctx context.Context, k Key, ttl time.Duration, bypass bool, load Loader) ([]byte, error) {
	key, err := k.digest()
	if err != nil || load == nil || ttl <= 0 || ttl > 24*time.Hour || c.Storage == nil {
		return nil, errState
	}
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	if bypass {
		return load(ctx)
	}
	c.once.Do(func() {
		for i := range c.locks {
			c.locks[i] = make(chan struct{}, 1)
		}
	})
	lock := c.locks[sha256.Sum256([]byte(key))[0]%128]
	select {
	case lock <- struct{}{}:
		defer func() { <-lock }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	now := time.Now
	if c.Now != nil {
		now = c.Now
	}
	at := now()
	v, ok, epoch, err := c.Storage.Read(ctx, key, at)
	if err != nil {
		return nil, err
	}
	if ok && v.Until.After(at) {
		c.hits.Add(1)
		if v.Missing {
			return nil, ErrAbsent
		}
		return v.Data, nil
	}
	c.misses.Add(1)
	data, err := load(ctx)
	missing := errors.Is(err, ErrAbsent)
	if missing {
		ttl = min(ttl, 10*time.Second)
		data = nil
	} else if err != nil {
		return nil, err
	}
	if len(data) <= 1<<20 {
		e := Entry{Data: data, Missing: missing, Until: at.Add(ttl)}
		if writeErr := c.Storage.Write(ctx, key, epoch, e, ttl); writeErr != nil {
			return nil, writeErr
		}
	}
	return data, err
}
func (c *Cache) Warm(ctx context.Context, k Key, ttl time.Duration, load Loader) error {
	_, err := c.Fetch(ctx, k, ttl, false, load)
	return err
}
func (c *Cache) AfterCommit(ctx context.Context, k Key, commitErr error) error {
	if commitErr != nil {
		return commitErr
	}
	return c.Invalidate(ctx, k.Tenant, k)
}
func (c *Cache) Invalidate(ctx context.Context, tenant string, k Key) error {
	key, err := k.digest()
	if err != nil || tenant != k.Tenant || c.Storage == nil {
		return errState
	}
	return c.Storage.Drop(ctx, key)
}
