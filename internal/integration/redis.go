package integration

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"net"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

// RemoteCache uses standalone Redis or Valkey. Store the invalidation
// counter on a dedicated instance without independent key eviction.
type RemoteCache struct{ client *redis.Client }

func OpenCache(kind, address string, config *tls.Config, password string) (*RemoteCache, error) {
	host, _, err := net.SplitHostPort(address)
	if err != nil || kind != "redis" && kind != "valkey" || host == "" {
		return nil, errState
	}
	local := net.ParseIP(host).IsLoopback()
	if config == nil && (!local || password != "") {
		return nil, errState
	}
	if config != nil {
		if config.InsecureSkipVerify {
			return nil, errState
		}
		config = config.Clone()
		config.MinVersion = max(config.MinVersion, tls.VersionTLS12)
	}
	client := redis.NewClient(&redis.Options{Addr: address, TLSConfig: config, Password: password, PoolSize: 8, DialTimeout: 2 * time.Second, ReadTimeout: 2 * time.Second, WriteTimeout: 2 * time.Second, MaxRetries: -1, ContextTimeoutEnabled: true})
	return &RemoteCache{client}, nil
}
func (c *RemoteCache) Close() error { return c.client.Close() }

const epochKey = "kp:invalidation:version"

func (c *RemoteCache) Read(ctx context.Context, key string, now time.Time) (Entry, bool, string, error) {
	vals, err := c.client.MGet(ctx, epochKey, key).Result()
	if err != nil {
		return Entry{}, false, "", err
	}
	version, _ := vals[0].(string)
	data, ok := vals[1].(string)
	if !ok {
		return Entry{}, false, version, nil
	}
	var e Entry
	if len(data) > 2<<20 || json.Unmarshal([]byte(data), &e) != nil {
		return Entry{}, false, "", errState
	}
	return e, e.Until.After(now), version, nil
}

var publishCache = redis.NewScript(`
if (redis.call("GET",KEYS[1]) or "") ~= ARGV[1] then return 0 end
redis.call("SET",KEYS[2],ARGV[2],"PX",ARGV[3])
return 1`)

func (c *RemoteCache) Write(ctx context.Context, key, version string, e Entry, ttl time.Duration) error {
	data, err := json.Marshal(e)
	if err != nil {
		return err
	}
	return publishCache.Run(ctx, c.client, []string{epochKey, key}, version, data, max(int64(1), ttl.Milliseconds())).Err()
}

var invalidateCache = redis.NewScript(`
redis.call("INCR",KEYS[1])
return redis.call("DEL",KEYS[2])`)

func (c *RemoteCache) Drop(ctx context.Context, key string) error {
	return invalidateCache.Run(ctx, c.client, []string{epochKey, key}).Err()
}

// Stream uses one stable worker identifier per consumer. On restart,
// unfinished messages for the same consumer take priority over new ones.
type Stream struct {
	client                       *redis.Client
	contract                     Contract
	tenant, group, consumer, key string
}

func (c *RemoteCache) Stream(contract Contract, tenant, group, consumer string) Stream {
	return Stream{c.client, contract, tenant, group, consumer, "kp:events:" + tenant + ":" + contract.Topic + ":" + contract.kind()}
}
func (s Stream) valid() bool {
	return s.client != nil && s.contract.valid() && name.MatchString(s.tenant) && name.MatchString(s.group) && name.MatchString(s.consumer)
}
func (s Stream) Prepare(ctx context.Context) error {
	if !s.valid() {
		return errState
	}
	err := s.client.XGroupCreateMkStream(ctx, s.key, s.group, "0").Err()
	if err != nil && strings.HasPrefix(err.Error(), "BUSYGROUP ") {
		return nil
	}
	return err
}
func (s Stream) Send(ctx context.Context, topic, group, key string, data []byte) error {
	if !s.valid() || topic != s.contract.Topic || group != s.group {
		return errState
	}
	e, err := s.contract.Decode(s.tenant, data)
	if err != nil || e.Key != key {
		return errState
	}
	return s.client.XAdd(ctx, &redis.XAddArgs{Stream: s.key, Values: map[string]any{"key": key, "data": data}}).Err()
}
func (s Stream) Lag(ctx context.Context) (int64, error) {
	if !s.valid() {
		return 0, errState
	}
	groups, err := s.client.XInfoGroups(ctx, s.key).Result()
	if err != nil {
		return 0, err
	}
	for _, g := range groups {
		if g.Name == s.group && g.Lag >= 0 {
			return g.Pending + g.Lag, nil
		}
	}
	return 0, errState
}
func (s Stream) Receive(ctx context.Context, handle func(Event) error) error {
	if !s.valid() || handle == nil {
		return errState
	}
	for _, id := range []string{"0", ">"} {
		records, err := s.client.XReadGroup(ctx, &redis.XReadGroupArgs{Streams: []string{s.key, id}, Consumer: s.consumer, Group: s.group, Count: 1, Block: -1}).Result()
		if err == redis.Nil {
			continue
		}
		if err != nil {
			return err
		}
		for _, stream := range records {
			for _, item := range stream.Messages {
				raw, _ := item.Values["data"].(string)
				event, err := s.contract.Decode(s.tenant, []byte(raw))
				if err != nil || event.Key != item.Values["key"] {
					return errState
				}
				if err = handle(event); err != nil {
					return err
				}
				n, err := s.client.XAck(ctx, s.key, s.group, item.ID).Result()
				if err != nil {
					return err
				}
				if n != 1 {
					return ErrConflict
				}
				return nil
			}
		}
	}
	return ErrAbsent
}
