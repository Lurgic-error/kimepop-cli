const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { go, digest } = require("./fixtures/release-lab.cjs");
const { catalogue } = require("./fixtures/extension-docs.cjs");

test(
  "The Go extension catalog binds the exact installed keys, source and signed lock",
  { skip: !go, timeout: 45000 },
  async (t) => {
    const { ctx, expected, file, lock, revision, trusted } = await catalogue(t);
    const response = await fetch(ctx.origin + "/operations", {
      method: "POST",
      headers: { origin: ctx.origin, "content-type": "application/json", "x-kimepop-session": randomUUID() },
      body: JSON.stringify({ action: "extensionDocs", revision }),
    });
    assert.equal(response.status, 403);
    for (const input of [
      { revision: ctx.revision },
      { path: "outside.md" },
      { entry: "places" },
      { command: "run" },
    ])
      await ctx.call("extensionDocs", { revision, ...input }, 422);
    const actual = await ctx.call("extensionDocs", { revision });
    assert.equal(actual.name, "desk-extensions.md");
    assert.equal(actual.size, expected.length);
    assert.equal(actual.sha256, digest(expected));
    assert.deepEqual(Buffer.from(actual.data, "base64"), expected);
    process.env.KIMEPOP_EXTENSION_KEYS = "{}";
    await ctx.call("extensionDocs", { revision }, 422);
    process.env.KIMEPOP_EXTENSION_KEYS = trusted;
    assert.deepEqual(fs.readFileSync(file), lock);
    assert.equal((await ctx.project()).revision, revision);
    assert.equal((await ctx.status()).runs.length, 0);
    fs.writeFileSync(file, "{}");
    await ctx.call("extensionDocs", { revision }, 422);
  },
);
