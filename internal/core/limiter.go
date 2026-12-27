package core

import (
	"context"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/Lurgic-error/kimepop-cli/internal/identity"
)

const window = 15 * time.Minute
const maxKeys = 5000

type bucket struct {
	used    int
	expires time.Time
}
type buckets map[string]*bucket

type limiter struct {
	sync.Mutex
	hits, pairs buckets
}

func network(ip string) string {
	addr, err := netip.ParseAddr(ip)
	if err != nil {
		return ip
	}
	addr = addr.WithZone("").Unmap()
	if addr.Is4() {
		return addr.String()
	}
	return netip.PrefixFrom(addr, 64).Masked().String()
}

// Reclaim expired entries first, then the least-used live counter. A
// throttled entry stays until its window expires, even under key churn.
func (b buckets) makeRoom(now time.Time, ceiling int) bool {
	if len(b) < maxKeys {
		return true
	}
	minCount := ceiling + 1
	var victim string
	for key, entry := range b {
		if !entry.expires.After(now) {
			delete(b, key)
			return true
		}
		if entry.used < minCount {
			victim, minCount = key, entry.used
		}
	}
	if minCount > ceiling {
		return false
	}
	delete(b, victim)
	return true
}

func (b buckets) hit(key string, now time.Time, ceiling int, closed bool) (*bucket, bool) {
	entry := b[key]
	if entry == nil || !entry.expires.After(now) {
		if entry == nil && !b.makeRoom(now, ceiling) {
			return nil, !closed
		}
		entry = &bucket{expires: now.Add(window)}
		b[key] = entry
	}
	entry.used++
	return entry, entry.used <= ceiling
}

type loginBudgets interface {
	ReserveLogin(ctx context.Context, network, pair string, now time.Time) (func(), error)
}

func loginKeys(ip, email string) (string, string) {
	ip = network(ip)
	key := []rune(strings.ToLower(strings.TrimSpace(email)))
	return ip, ip + "/" + identity.Digest(string(key[:min(len(key), 254)]))
}

// Every request must pass the network limit. If all pair slots are
// throttled, a new pair still has the network budget. A successful request
// refunds only its own charges, even across a window rollover.
func (l *limiter) charge(ip, email string, now time.Time) func() {
	ip, pair := loginKeys(ip, email)
	l.Lock()
	defer l.Unlock()
	if l.hits == nil {
		l.hits = buckets{}
	}
	if l.pairs == nil {
		l.pairs = buckets{}
	}
	coarse, ok := l.hits.hit(ip, now, 100, true)
	if !ok {
		return nil
	}
	fine, ok := l.pairs.hit(pair, now, 10, false)
	if !ok {
		return nil
	}
	return sync.OnceFunc(func() {
		l.Lock()
		defer l.Unlock()
		coarse.used--
		if fine != nil {
			fine.used--
		}
	})
}
