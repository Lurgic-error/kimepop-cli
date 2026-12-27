package core

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestNodeLoginLimiter(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		name, a, b string
		shared     bool
	}{
		{"pair", "127.0.0.1", "127.0.0.1", true}, {"otherIP", "127.0.0.1", "127.0.0.2", false},
		{"mapped", "::ffff:127.0.0.1", "127.0.0.1", true}, {"ipv6Subnet", "2001:db8::123", "2001:0db8:0:0:1::1", true}, {"otherSubnet", "2001:db8::1", "2001:db8:0:1::1", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			l := limiter{hits: map[string]*bucket{}}
			for range 10 {
				if l.charge(tc.a, " A@example.org ", now) == nil {
					t.Fatal("early denial")
				}
			}
			if (l.charge(tc.b, "a@EXAMPLE.ORG", now) == nil) != tc.shared {
				t.Error("incorrect network or pair isolation")
			}
			if l.charge(tc.a, "other@example.org", now) == nil {
				t.Error("unrelated pair refused")
			}
			if l.charge(tc.a, "a@example.org", now.Add(15*time.Minute)) == nil {
				t.Error("expired window")
			}
		})
	}
	t.Run("clamp", func(t *testing.T) {
		l := limiter{hits: map[string]*bucket{}}
		for i := range 11 {
			if (l.charge("local", strings.Repeat("x", 254)+fmt.Sprint(i), now) == nil) != (i == 10) {
				t.Fatal("oversized keys split the budget")
			}
		}
	})
	t.Run("coarseAndCredit", func(t *testing.T) {
		l := limiter{hits: map[string]*bucket{}}
		for i := range 99 {
			if l.charge("local", fmt.Sprint(i), now) == nil {
				t.Fatal(i)
			}
		}
		credit := l.charge("local", "known", now)
		if credit == nil {
			t.Fatal("early denial")
		}
		credit()
		if l.charge("local", "new", now) == nil || l.charge("local", "another", now) != nil {
			t.Fatal("success credited more or less than one")
		}
	})
	t.Run("pressure", func(t *testing.T) {
		l := limiter{hits: map[string]*bucket{}}
		for range 11 {
			l.charge("first", "first", now)
		}
		for i := range 5010 {
			if l.charge(fmt.Sprint(i), "other", now) == nil {
				t.Fatalf("refused unrelated caller at %d", i)
			}
		}
		if l.charge("first", "first", now) != nil {
			t.Fatal("evicted throttled entry")
		}
	})
}

func TestLimiterSaturation(t *testing.T) {
	now := time.Now()
	l := limiter{hits: map[string]*bucket{}}
	// Fill the fine map with blocked pairs, while each IP still has budget.
	for i := range 5000 {
		for range 11 {
			l.charge(fmt.Sprint(i/8), fmt.Sprint(i), now)
		}
	}
	if l.charge("other", "new", now) == nil {
		t.Fatal("saturated pairs denied a fresh address")
	}
	if l.charge("0", "0", now) != nil {
		t.Fatal("discarded live throttle")
	}
	l = limiter{hits: map[string]*bucket{}}
	for i := range 5000 {
		ip := fmt.Sprint(i)
		for range 101 {
			l.charge(ip, "test", now)
		}
	}
	if l.charge("other", "new", now) != nil {
		t.Fatal("unbounded admission on full network map")
	}
	if l.charge("other", "new", now.Add(15*time.Minute)) == nil {
		t.Fatal("expired entries not evicted")
	}
}

func TestLoginCreditIsRequestLocal(t *testing.T) {
	now := time.Now()
	l := limiter{}
	for range 9 {
		if l.charge("local", "caller", now) == nil {
			t.Fatal("early refusal")
		}
	}
	credit := l.charge("local", "caller", now)
	if credit == nil {
		t.Fatal("request at the limit was refused")
	}
	credit()
	credit()
	if l.charge("local", "caller", now) == nil || l.charge("local", "caller", now) != nil {
		t.Fatal("the caller must be able to return its own charge exactly once")
	}
}
