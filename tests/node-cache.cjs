const assert = require("node:assert/strict");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { Cache, Absent, memory, redis } = require("../templates/core/utils/cache");

const key = {
  tenant: "east",
  subject: "clerk",
  scope: "read-7",
  kind: "record",
  resource: "orders",
  selector: "42",
};
async function exercise(store, peer = store) {
  let time = 100;
  let calls = 0;
  const a = new Cache(store, () => time);
  const b = new Cache(peer, () => time);
  const fetch = (k = key, bypass = false) =>
    a.fetch(
      k,
      60000,
      async () => {
        await delay(1);
        return Buffer.from(String(++calls));
      },
      { bypass },
    );
  const got = await Promise.all(Array.from({ length: 20 }, () => fetch()));
  assert.equal(calls, 1);
  got[0][0] = 120;
  assert.equal(got[1].toString(), "1");
  assert.equal((await fetch()).toString(), "1");
  assert.equal((await fetch(key, true)).toString(), "2");
  assert.equal((await b.fetch(key, 60000, () => Buffer.from("miss"))).toString(), "1");
  for (const other of [
    { tenant: "west" },
    { subject: "b" },
    { scope: "read-8" },
    { kind: "query" },
    { kind: "reference" },
    { resource: "sales" },
    { selector: "43" },
  ])
    assert.notEqual((await fetch({ ...key, ...other })).toString(), "1");
  await assert.rejects(a.invalidate("west", key));
  await assert.rejects(a.afterCommit(key, Error("rollback")), /rollback/);
  assert.equal((await fetch()).toString(), "1");
  await b.afterCommit(key);
  assert.notEqual((await fetch()).toString(), "1");
  time += 61000;
  await a.warm(key, 60000, async () => Buffer.from("warm"));
  assert.equal((await fetch()).toString(), "warm");
  await a.invalidate("east", key);
  const missing = () =>
    a.fetch(key, 60000, async () => {
      calls++;
      throw new Absent();
    });
  const before = calls;
  await assert.rejects(missing(), Absent);
  await assert.rejects(missing(), Absent);
  assert.equal(calls, before + 1);
  time += 10001;
  assert.notEqual((await fetch()).toString(), "warm");
  await a.invalidate("east", key);
  await a.fetch(key, 60000, async () => {
    await b.invalidate("east", key);
    return Buffer.from("stale");
  });
  assert.notEqual((await fetch()).toString(), "stale");
  assert.ok(a.metrics().hits && a.metrics().misses);
}

test("Node bounded cache isolates actors and permissions, protects invalidations and expires absences", async () => {
  await exercise(memory(16));
  const c = new Cache(memory(1));
  await assert.rejects(c.fetch({ ...key, subject: "" }, 1, () => Buffer.from("invalid")));
  await assert.rejects(c.fetch(key, 86400001, () => Buffer.from("invalid")));
  await assert.rejects(
    c.fetch(key, 100, () => {
      throw Error("temporary");
    }),
    /temporary/,
  );
  await c.warm(key, 1000, () => Buffer.alloc((1 << 20) + 1));
  assert.equal((await c.fetch(key, 1000, () => Buffer.from("small"))).toString(), "small");
  await c.warm({ ...key, selector: "different" }, 1000, () => Buffer.from("2"));
  assert.equal((await c.fetch(key, 1000, () => Buffer.from("evicted"))).toString(), "evicted");
});

test(
  "separate Node clients share Redis cache and reject stale publication",
  { skip: process.env.KP_PRIVATE_CACHE !== "1", timeout: 60000 },
  async (t) => {
    const docker = (...args) =>
      execFileSync("docker", args, { encoding: "utf8", timeout: 15000, stdio: "pipe" }).trim();
    assert.match(
      process.env.DOCKER_HOST || docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}"),
      /^unix:\/\//,
    );
    const image = "redis:7.4-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe";
    const id = docker("run", "--pull=never", "--rm", "-d", "-p", "127.0.0.1::6379", image);
    try {
      const address = docker("port", id, "6379/tcp");
      assert.match(address, /^127\.0\.0\.1:\d+$/);
      const clients = [1, 2].map(() =>
        require("redis").createClient({
          url: "redis://" + address,
          socket: { connectTimeout: 2000, reconnectStrategy: (tries) => (tries > 10 ? false : 50) },
        }),
      );
      try {
        for (const client of clients) {
          client.on("error", () => {});
          await client.connect();
        }
        t.diagnostic((await clients[0].info("server")).match(/redis_version:[\d.]+/)[0]);
        await exercise(redis(clients[0]), redis(clients[1]));
        const records = new Cache(redis(clients[0]));
        const shared = { ...key, selector: "process" };
        await records.warm(shared, 60000, () => Buffer.from("before"));
        const other = execFileSync(process.execPath, [require.resolve("./fixtures/cache-reader.cjs")], {
          input: JSON.stringify({ address, key: shared }),
          encoding: "utf8",
          timeout: 10000,
        });
        assert.equal(other, "before");
        assert.equal((await records.fetch(shared, 60000, () => Buffer.from("after"))).toString(), "after");
      } finally {
        for (const client of clients) if (client.isOpen) await client.disconnect();
      }
    } finally {
      docker("rm", "-f", id);
    }
  },
);
