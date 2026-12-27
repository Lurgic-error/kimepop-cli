const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const server = require("../gui/server");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;

async function fixture(t) {
  const host = await server({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const origin = "http://127.0.0.1:" + host.address().port;
  return (runtime, raw = JSON.stringify(runtime), from = origin) =>
    fetch(origin + "/cli-reference", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: from },
      body: raw,
    });
}

test("guide serves the current Node command output without opening a project", async (t) => {
  const request = await fixture(t);
  const response = await request("node");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const cli = (...args) =>
    execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], { encoding: "utf8" });
  assert.deepEqual(await response.json(), {
    runtime: "node",
    version: cli("--version").trim(),
    fields: cli("field-types"),
  });
});
test("guide exports the exact Go schema, fields and three completion scripts", { skip: !go }, async (t) => {
  const request = await fixture(t);
  const response = await request("go");
  assert.equal(response.status, 200);
  const cli = (...args) => execFileSync(go, args, { encoding: "utf8" });
  assert.deepEqual(await response.json(), {
    runtime: "go",
    version: JSON.parse(cli("version")).version,
    fields: cli("field-types"),
    schema: cli("spec-schema"),
    ...Object.fromEntries(["bash", "zsh", "fish"].map((shell) => [shell, cli("completion", shell)])),
  });
});
test("guide refuses generic command arguments and requires local origin", async (t) => {
  const request = await fixture(t);
  for (const invalid of [
    "Go",
    "go --help",
    ["go"],
    null,
    { runtime: "go", command: "test" },
    { runtime: "node" },
  ]) {
    assert.equal((await request(invalid)).status, 400);
  }
  assert.equal((await request("go", '"go" "node"')).status, 400);
  assert.equal((await request("go", " ".repeat(256))).status, 413);
  assert.equal((await request("node", undefined, "https://elsewhere.invalid")).status, 403);
});
test("unavailable Go metadata gives safe feedback while Node help stays available", async (t) => {
  const old = process.env.KIMEPOP_GO;
  process.env.KIMEPOP_GO = "/unavailable/keep-private/kimepop-go";
  t.after(() => {
    if (old === undefined) delete process.env.KIMEPOP_GO;
    else process.env.KIMEPOP_GO = old;
  });
  const request = await fixture(t);
  const missing = await request("go");
  assert.equal(missing.status, 422);
  assert.match(await missing.text(), /^Install a compatible kimepop-go on the local computer\.$/);
  assert.equal((await request("node")).status, 200);
});
