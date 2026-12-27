const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture, binary } = require("./fixtures/oidc-provision.cjs");
const { host } = require("./fixtures/source-history.cjs");
const route = "/oidc-profile";

for (const go of [false, true])
  test(
    (go ? "Go" : "Node.js") +
      " operator checks, reviews and installs a service-bound profile without approving any grant",
    { skip: go && !binary, timeout: 90000 },
    async (t) => {
      const { root, source, installed, gui, revision, safe, run } = await fixture(t, go);
      const api = async (body, status, token) => {
        const result = await gui.request(route, body, status, token);
        safe(result);
        return result;
      };
      const inspect = { action: "inspect" };
      const next = await api(inspect);
      assert.equal(next.state, "pending");
      assert.deepEqual(next.template, JSON.parse(run("--template")));
      assert.equal(next.revision, revision);
      await api(inspect, 403, "");
      await api({ ...inspect, file: "ignore" }, 422);
      await api({ action: "review", revision: revision + "1" }, 422);
      const plan = await api({ action: "review", revision });
      assert.deepEqual(plan.permissions, ["item:read", "item:create"]);
      assert.match(plan.review, /^[a-f0-9]{64}$/);
      assert.equal(fs.existsSync(installed), false);
      const check = { action: "check", review: plan.review };
      const delayed = await api({ action: "review", revision });
      assert.equal((await api({ action: "check", review: delayed.review })).state, "withdrawn");
      await api({ action: "apply", review: delayed.review }, 422);
      assert.ok(!fs.existsSync(installed));
      const apply = { ...check, action: "apply" };
      await api({ ...apply, review: "d".repeat(64) }, 422);
      await api({ ...apply, permissions: ["item:read"] }, 422);
      await api({ ...apply, environment: {} }, 422);
      const preview = await fetch(gui.origin + route, {
        method: "POST",
        headers: { origin: gui.origin, "content-type": "application/json", "x-kimepop-session": gui.session },
        body: '{"action":"inspect","action":"apply","review":"' + plan.review + '"}',
      });
      assert.equal(preview.status, 400);
      const before = fs.readFileSync(source);
      const [left, right] = await Promise.all([api(apply), api(apply)]);
      for (const result of [left, right, await api(check)]) {
        assert.equal(result.state, "installed");
        assert.equal(result.review, plan.review);
      }
      const reopened = await host(root);
      t.after(() => reopened.close());
      assert.equal((await reopened.request(route, check)).state, "installed");
      assert.ok(fs.readFileSync(installed).equals(before));
      assert.notEqual(fs.statSync(source).ino, fs.statSync(installed).ino);
      assert.equal(fs.statSync(installed).mode & 0o077, 0);
      assert.match(run("--check"), /profile is valid/);
      assert.equal((await api(inspect)).state, "available");
      const state = await gui.request("/settings", { action: "read" });
      assert.deepEqual(state.oidcAccess.selected, []);
      assert.equal(state.oidcAccess.source, "available");
      await api({ action: "review", revision }, 422);
      const journal = fs
        .readdirSync(process.env.KIMEPOP_GUI_HOME, { recursive: true })
        .find((n) => n.endsWith("console-activity.ndjson"));
      assert.ok(journal);
      const events = fs
        .readFileSync(path.join(process.env.KIMEPOP_GUI_HOME, journal), "utf8")
        .trim()
        .split("\n")
        .map((s) => JSON.parse(s));
      safe(events);
      assert.equal(events.filter((e) => e.action === "oidc-profile" && e.state === "complete").length, 1);
      fs.unlinkSync(installed);
      assert.equal((await api(check)).state, "changed");
      await api(apply, 422);
      assert.ok(!fs.existsSync(installed));
    },
  );

test("provider staging rejects changed private inputs, ambiguous roots, expired reviews and wrong file modes", async (t) => {
  const { source, installed, stage, gui, folder, revision, values, run, safe } = await fixture(t, false);
  const api = (action, fields = {}, status) => gui.request(route, { action, ...fields }, status);
  const review = async () => ({ review: (await api("review", { revision })).review });
  const plan = await review();
  fs.unlinkSync(source);
  stage({ ...values, KIMEPOP_OIDC_PERMISSIONS: "item:create" });
  await api("apply", plan, 422);
  assert.equal((await api("check", plan)).state, "changed");
  assert.ok(!fs.existsSync(installed));
  if (process.platform !== "win32") {
    fs.chmodSync(source, 0o644);
    assert.equal((await api("inspect")).state, "invalid");
    await api("review", { revision }, 422);
    fs.chmodSync(source, 0o600);
  }
  const second = await review();
  const original = Date.now;
  try {
    Date.now = () => original() + 12 * 60000;
    await api("apply", second, 422);
    assert.equal((await api("check", second)).state, "expired");
  } finally {
    Date.now = original;
  }
  const stored = fs.readFileSync(source);
  fs.writeFileSync(source, "{" + values.KIMEPOP_OIDC_CLIENT_SECRET);
  const state = await api("inspect");
  safe(state);
  assert.equal(state.state, "invalid");
  fs.writeFileSync(source, stored);
  const valid = JSON.parse(stored);
  fs.writeFileSync(source, JSON.stringify({ ...valid, root: folder }));
  assert.equal((await api("inspect")).state, "invalid");
  fs.writeFileSync(source, stored);
  const latest = await review();
  fs.unlinkSync(source);
  stage();
  fs.copyFileSync(source, installed);
  await api("apply", latest, 422);
  assert.match(run("--check"), /profile is valid/);
  assert.equal((await api("check", latest)).state, "changed");
  assert.equal((await api("inspect")).state, "available");
  fs.unlinkSync(installed);
  fs.unlinkSync(source);
  assert.equal((await api("inspect")).state, "empty");
  delete process.env.KIMEPOP_GUI_OIDC_DIR;
  assert.equal((await api("inspect")).state, "unconfigured");
});
