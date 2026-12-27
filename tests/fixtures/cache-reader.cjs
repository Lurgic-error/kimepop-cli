// Test only. Connect to the fixture's isolated loopback listener.
const { Cache, redis } = require("../../templates/core/utils/cache");
const { createClient } = require("redis");
const assert = require("node:assert/strict");
async function read() {
  const { address, key } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  const client = createClient({ url: "redis://" + address, socket: { reconnectStrategy: false } });
  await client.connect();
  try {
    const records = new Cache(redis(client));
    const bytes = await records.fetch(key, 60000, () => {
      throw Error("Expected a populated cache.");
    });
    await records.afterCommit(key);
    process.stdout.write(bytes);
  } finally {
    await client.disconnect();
  }
}
read().catch(() => {
  process.exitCode = 1;
});
