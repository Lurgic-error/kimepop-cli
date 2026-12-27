const assert = require("node:assert/strict");
const test = require("node:test");
const { createHash } = require("node:crypto");
const versions = require("../gui/file-versions");

test("unmodified and unordered legacy file lists continue the largest saved version", () => {
  const prior = [
    { name: "item.txt", version: 2 },
    { name: "item.txt", version: 5 },
    { name: "other.txt", version: 12 },
  ];
  assert.equal(versions.next(prior, undefined, "item.txt"), 6);
  assert.equal(versions.next(prior, undefined, "abc.txt"), 1);
  assert.throws(() =>
    versions.next([{ name: "item.txt", version: Number.MAX_SAFE_INTEGER }], {}, "item.txt"),
  );
  assert.throws(() => versions.next([{ name: "item.txt", version: -1 }], {}, "item.txt"));
});
test("retiring older copies cannot issue the latest label twice or save deleted names", () => {
  const history = {};
  for (const n of [4, 7, 3]) versions.retire(history, { name: "private-note.txt", version: n });
  const saved = JSON.stringify(history);
  assert.equal(saved.includes("private-note"), false);
  assert.equal(versions.next([], JSON.parse(saved), "private-note.txt"), 8);
  assert.equal(versions.next([], JSON.parse(saved), "another-note.txt"), 1);
  const key = createHash("sha256").update("private-note.txt").digest("hex");
  assert.throws(() => versions.next([], { removed: { [key]: "8" } }, "private-note.txt"));
});
test("a long-lived project keeps bounded metadata without reusing retired labels", () => {
  const history = {};
  for (let n = 1; n < 5000; n++) versions.retire(history, { name: n + ".txt", version: (n % 6) + 1 });
  assert.ok(Buffer.byteLength(JSON.stringify(history)) < 340000);
  for (let n = 1; n < 5000; n++) assert.ok(versions.next([], history, n + ".txt") > (n % 6) + 1);
});
