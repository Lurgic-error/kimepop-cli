# Scoped caching for generated Node.js services

Import the generated cache from the service's composition root. Create a cache once per process. Authorize each request before reading it. Construct the key from verified server-side identity, tenant, access revision, purpose, resource and complete query. Include service identity in the resource and change the scope whenever filtering or access rights change. Never cache authentication secrets, private drafts or authorization decisions.

```js
const { Cache, memory, redis, Absent } = require("./src/core").cache;
const records = new Cache(memory(128));

async function readOrder(actor, orderId) {
  await assertOrderRead(actor, orderId);
  const key = {
    tenant: actor.tenant,
    subject: actor.userId,
    scope: JSON.stringify([actor.purpose, actor.accessRevision]),
    kind: "record",
    resource: "inventory.orders.v1",
    selector: orderId,
  };
  const bytes = await records.fetch(key, 30000, async () => {
    const order = await loadPermittedOrder(actor, orderId);
    if (!order) throw new Absent();
    return Buffer.from(JSON.stringify(order));
  });
  return JSON.parse(bytes.toString());
}
```

Use `kind` values `record`, `query` or `reference`. Supply a millisecond TTL from 1 through 86,400,000. The caller owns the loader and the permission checks. Pass `{ bypass: true }` as the fourth argument for a fresh load that leaves the cache untouched. `warm(key, ttl, load)` performs the same fetch without returning its data. `metrics()` returns process-local hits and loader misses.

Entries larger than 1 MiB bypass storage. Only explicit `Absent` errors are cached, for at most ten seconds. Authorization, validation and transport failures propagate. Identical requests within one cache instance share their in-flight load. A new invalidation epoch prevents a pre-invalidation load from populating the cache after a concurrent write.

For multiple replicas inject a connected node-redis client with `new Cache(redis(client))`. The client implements `mGet` and `eval`. Use a dedicated standalone Redis instance with authenticated TLS for remote access, bounded client timeouts and no independent eviction of the epoch counter. Keep replica clocks synchronized. Cache entries contain the application bytes in base64. Restrict cache access like service database access. Treat an unavailable cache or failed invalidation as an error and reconcile before trusting subsequent cached reads.

Call `await records.afterCommit(key)` for every affected key after the owning transaction commits. Passing the failed transaction's error as the second argument propagates it without invalidation. A consumer of durable invalidation events can call `await records.invalidate(event.tenant, key)`. Cross-tenant events fail. For changes affecting many queries or readers, advance a shared revision included in all affected scopes. Integrate durable events through the owning service's outbox when required. Generated routes do not automatically cache reads or invalidate related queries.

Run `node --test tests/node-cache.cjs` for memory. For the live test, supply node-redis in `NODE_PATH`, the pinned local Docker image named in the test and `KP_PRIVATE_CACHE=1`. The test starts a disposable Redis on loopback and verifies two independent clients.

## Local evidence

On 27 December 2026, [the Node.js test](../tests/node-cache.cjs) exercised process-local memory and a private Redis 7.4.12 container. Two clients verified scope isolation and rejection of stale publication. A separate [reader process](../tests/fixtures/cache-reader.cjs) read the parent's entry and invalidated it. The parent then observed a fresh load. The Go [memory](../internal/integration/cache_test.go) and [Redis](../internal/integration/redis_test.go) tests passed with the race detector on the same development host. The API contracts share the scope and invalidation requirements. Each service owns its own cache namespace. Multi-host failover, network loss and production performance remain unverified.
