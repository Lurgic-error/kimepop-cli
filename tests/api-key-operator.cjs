const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, createHmac, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixtures/privacy-inventory.cjs");
const { service } = require("./fixtures/workflow-service.cjs");
const { privateHome, host } = require("./fixtures/source-history.cjs");
const route = "/api-keys";
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const issue = {
  operation: "issue",
  id: "reporter",
  signed: true,
  permissions: ["claim:read"],
  minutes: 60,
};
const prepare = (revision, edition, change = issue) => ({
  action: "review",
  revision,
  edition,
  ...change,
});
const directory = (root) =>
  path.join(
    process.env.KIMEPOP_GUI_HOME,
    createHash("sha256").update(fs.realpathSync(root)).digest("hex"),
    "machine-keys",
  );
const safe = (data) =>
  assert.doesNotMatch(JSON.stringify(data), /signingKey|digest|authorization|ApiKey |"token"|jwt_secret/i);
const check = (review) => ({ action: "check", review });
const apply = (review) => ({ action: "apply", review });

test("machine keys require a trusted standard Go service", async (t) => {
  const { gui, revision } = await fixture(t, "node");
  await gui.request(route, { action: "list" }, 403, "");
  await gui.request(route, { action: "list" }, 422);
  await gui.request(route, prepare(revision, 0), 422);
});

test(
  "the local key registry publishes one reviewed revision and rejects stale, ambiguous or altered actions",
  {
    skip: !go,
    timeout: 120000,
  },
  async (t) => {
    const { gui, revision, root, file, saved, run } = await fixture(t, "go");
    const dir = directory(root);
    const api = (body, code) => gui.request(route, body, code);
    const list = () => api({ action: "list" });
    const initial = await list();
    assert.equal(initial.edition, 0);
    assert.deepEqual(initial.keys, []);
    assert.ok(initial.grants.includes("claim:read"));
    assert.ok(initial.grants.every((g) => !g.includes("*") && !g.startsWith("console:")));
    for (const patch of [
      { permissions: [] },
      { permissions: ["*"] },
      { permissions: ["claim:read", "claim:read"] },
      { permissions: ["other:run"] },
      { permissions: ["users:delete"] },
      { minutes: 0 },
      { minutes: 525601 },
      { signed: 1 },
      { id: "../wrong" },
      { output: "elsewhere" },
      { input: "someone" },
      { edition: -1 },
    ])
      await api(prepare(revision, 0, { ...issue, ...patch }), 422);
    const raw = await fetch(gui.origin + route, {
      method: "POST",
      headers: { origin: gui.origin, "x-kimepop-session": gui.session, "content-type": "application/json" },
      body: '{"action":"apply","action":"list"}',
    });
    assert.equal(raw.status, 400);
    const review = (await api(prepare(revision, 0))).review;
    const other = (await api(prepare(revision, 0, { ...issue, id: "other" }))).review;
    await api({ ...apply(review), permissions: ["claim:delete"] }, 422);
    const savedKey = await api(apply(review));
    assert.equal(savedKey.state, "saved");
    assert.equal(savedKey.edition, 1);
    assert.equal(savedKey.id, issue.id);
    safe(savedKey);
    const first = path.join(dir, "revisions/1");
    for (const name of ["registry.json", "client.json"]) {
      const stat = fs.lstatSync(path.join(first, name));
      assert.equal(stat.mode & 0o777, 0o600);
      assert.ok(stat.isFile() && stat.nlink === 1);
    }
    assert.deepEqual(await api(check(review)), savedKey);
    assert.deepEqual(await api(apply(review)), savedKey);
    assert.equal((await api(apply(other))).state, "rejected");
    const visible = await list();
    safe(visible);
    assert.equal(visible.edition, 1);
    assert.deepEqual(
      visible.keys,
      JSON.parse(run("api-key", "list", "--input", path.join(first, "registry.json"))),
    );
    assert.equal(visible.keys[0].signed, true);
    await api(prepare(revision, 1, { ...issue, id: "Reporter" }), 422);
    const revoke = { operation: "revoke", id: issue.id };
    const cancel = (await api(prepare(revision, 1, revoke))).review;
    assert.equal((await api(check(cancel))).state, "rejected");
    assert.equal((await api(apply(cancel))).state, "rejected");
    const changed = (await api(prepare(revision, 1, revoke))).review;
    fs.appendFileSync(file, " ");
    assert.equal((await api(apply(changed))).state, "rejected");
    fs.writeFileSync(file, saved);
    const confirmed = (await api(prepare(revision, 1, revoke))).review;
    assert.equal((await api(apply(confirmed))).edition, 2);
    assert.deepEqual((await list()).keys, []);
    assert.deepEqual(fs.readdirSync(path.join(dir, "revisions")).sort(), ["1", "2"]);
    assert.equal(fs.existsSync(path.join(dir, "revisions/2/client.json")), false);
    assert.equal((await gui.request("/project")).revision, revision);
    assert.deepEqual(await api(check(review)), savedKey);
    const registry = path.join(dir, "revisions/2/registry.json");
    fs.renameSync(registry, registry + ".copy");
    fs.symlinkSync(registry + ".copy", registry);
    await api({ action: "list" }, 422);
  },
);

test(
  "import checks a private stock registry, refuses changes after review and never follows symlinks",
  {
    skip: !go,
    timeout: 120000,
  },
  async (t) => {
    const { gui, revision, root, run } = await fixture(t, "go");
    const dir = directory(root);
    const api = (body, code) => gui.request(route, body, code);
    const upload = prepare(revision, 0, { operation: "import" });
    assert.equal((await api({ action: "list" })).canImport, false);
    const target = path.join(dir, "import/registry.json");
    const scratch = path.join(dir, "old");
    run("api-key", "issue", "linked", "--ttl", "5m", "--permissions", "claim:read", "--output", scratch);
    const original = path.join(scratch, "registry.json");
    fs.symlinkSync(original, target);
    await api(upload, 422);
    fs.unlinkSync(target);
    fs.copyFileSync(original, target);
    fs.chmodSync(target, 0o644);
    await api(upload, 422);
    fs.chmodSync(target, 0o600);
    assert.ok((await api({ action: "list" })).canImport);
    const first = await api(upload);
    safe(first);
    assert.deepEqual(
      first.keys.map((k) => k.id),
      ["linked"],
    );
    fs.appendFileSync(target, "\n");
    assert.equal((await api(apply(first.review))).state, "rejected");
    const second = await api(upload);
    const result = await api(apply(second.review));
    safe(result);
    assert.equal(result.state, "saved");
    assert.deepEqual(
      (await api({ action: "list" })).keys.map((k) => k.id),
      ["linked"],
    );
    await api(prepare(revision, 1, { operation: "import" }), 422);
    assert.ok(!fs.existsSync(path.join(dir, "revisions/1/client.json")));
  },
);

test(
  "a modified review cannot redirect a confirmed key, and parallel operators publish a single edition",
  {
    skip: !go,
    timeout: 120000,
  },
  async (t) => {
    const { gui, revision, root } = await fixture(t, "go");
    const api = (body, code) => gui.request(route, body, code);
    const { review } = await api(prepare(revision, 0));
    const file = path.join(directory(root), "reviews", review, "review.json");
    const content = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, content.replace('"reporter"', '"changed"'));
    await api(apply(review), 422);
    assert.deepEqual((await api({ action: "list" })).keys, []);
    const second = await host(root);
    t.after(() => second.close());
    const previews = await Promise.all([
      api(prepare(revision, 0)),
      second.request(route, prepare(revision, 0, { ...issue, id: "other" })),
    ]);
    const results = await Promise.all([
      api(apply(previews[0].review)),
      second.request(route, apply(previews[1].review)),
    ]);
    assert.deepEqual(results.map((row) => row.state).sort(), ["rejected", "saved"]);
    const rows = await api({ action: "list" });
    assert.equal(rows.edition, 1);
    assert.deepEqual(
      rows.keys.map((k) => k.id),
      [results.find((r) => r.state === "saved").id],
    );
    const audit = require("../gui/activity")(path.dirname(directory(root)), root).inspect();
    assert.equal(
      audit.events.filter((e) => e.state === "complete" && e.description === "API key registry issue").length,
      1,
    );
    safe(audit);
  },
);

test(
  "Go service consumes the reviewed registry and drops the revoked client on restart",
  {
    skip: !go || process.env.KP_OPERATIONS_LIVE !== "1",
    timeout: 180000,
  },
  async (t) => {
    const { server, root, env, design, workspace } = await service(t, "go", (m) => {
      m.statuses = [];
      delete m.behavior;
    });
    privateHome(t, path.dirname(root));
    const gui = await host(root);
    t.after(() => gui.close());
    const revision = (await gui.request("/project")).revision;
    const api = (body) => gui.request(route, body);
    const read = (n, name) =>
      fs.readFileSync(path.join(directory(root), "revisions", String(n), name + ".json"), "utf8");
    const activate = async (n) => {
      await server.stop();
      env.KIMEPOP_API_KEYS = read(n, "registry");
      await server.start(design, "test", new AbortController().signal, []);
    };
    const first = await api(prepare(revision, 0));
    assert.equal((await api(apply(first.review))).state, "saved");
    const client = JSON.parse(read(1, "client"));
    async function status(method = "GET", signed = true) {
      const uri = "/api/v1/claims";
      const ts = String(Math.floor(Date.now() / 1000)),
        nonce = randomUUID();
      const headers = { authorization: client.authorization };
      if (signed) {
        const checksum = createHash("sha256").update("").digest("hex");
        Object.assign(headers, {
          "x-signature-timestamp": ts,
          "x-signature-nonce": nonce,
          "x-signature": createHmac("sha256", client.signingKey)
            .update([ts, nonce, method, uri, checksum].join("\n"))
            .digest("hex"),
        });
      }
      const response = await fetch(server.origin() + uri, { method, headers, redirect: "error" });
      await response.arrayBuffer();
      return response.status;
    }
    assert.equal(await status(), 401);
    await activate(1);
    assert.equal(await status("GET", false), 401);
    assert.equal(await status(), 200);
    assert.equal(await status("POST"), 403);
    const second = await api(prepare(revision, 1, { operation: "revoke", id: issue.id }));
    assert.equal((await api(apply(second.review))).state, "saved");
    assert.equal(await status(), 200, "preparing files must not change a running service");
    await activate(2);
    assert.equal(await status(), 401);
    assert.equal(workspace.read().revision, revision);
  },
);
