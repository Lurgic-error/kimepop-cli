const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const fixture = require("./fixtures/go-workspace.cjs");
const open = require("./fixtures/go-workspace-console.cjs");
const setup = { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 220000 };

test(
  "Manifest tools require an explicitly opened, trusted workspace and private owner configuration",
  setup,
  async (t) => {
    const f = fixture(t);
    f.run([f.manifest, f.output]);
    const picked = await open(t, f, f.output, true);
    const info = await picked.project();
    assert.ok(info.goWorkspace && !info.configured);
    await picked.call({ action: "review", task: "build", revision: info.revision }, 422);
    const signed = await open(t, f, f.output);
    const view = await signed.project();
    assert.ok(view.configured && view.goWorkspace && view.installed);
    assert.deepEqual(
      view.services.map((x) => [x.name, x.modules]),
      [
        ["billing", 0],
        ["carrier", 0],
        ["stock", 1],
      ],
    );
    const inspect = { action: "member", revision: view.revision, name: "stock" };
    assert.deepEqual(await signed.call(inspect), {
      name: "stock",
      modules: ["product"],
      owns: ["catalog"],
      requires: [],
    });
    await signed.call({ ...inspect, name: "unknown" }, 422);
    await signed.call({ ...inspect, revision: "0".repeat(64) }, 422);
    await signed.call({ ...inspect, owner: "billing" }, 422);
    await signed.send("/go-workspace", '{"action":"member","name":"stock","name":"billing"}', 400);
    await signed.send("/go-workspace", { action: "review" }, 403, "");
    await signed.send("/go-workspace", { action: "review" }, 403, undefined, "https://invalid.test");
    await signed.send("/go-workspace", '{"action":"status","id":"wrong","id":"unknown"}', 400);
    for (const route of [
      "/database",
      "/admin",
      "/operations",
      "/review",
      "/service",
      "/apply",
      "/source/history",
    ])
      await signed.send(route, {}, 403);
    for (const bad of [
      { output: f.output },
      { path: f.profile },
      { command: f.cli },
      { service: "stock" },
      { secrets: {} },
    ])
      await signed.review("build", bad, 422);
    await signed.review("deploy", {}, 422);
    await signed.review("create", {}, 422);
    const build = await signed.review("build");
    assert.deepEqual(build.targets, ["billing", "stock"]);
    assert.equal(build.state, "reviewed");
    await signed.call({ action: "cancel", id: build.id });
    assert.equal((await signed.status(build.id)).state, "cancelled");
    await signed.apply(build.id, 422);
    await signed.status(randomUUID(), 422);
    const verify = await signed.review("verify");
    assert.equal(verify.steps.length, 3);
    assert.ok(verify.steps[2].includes("-race"));
    await signed.call({ action: "cancel", id: verify.id });
    fs.chmodSync(f.profile, 0o644);
    await signed.call({ action: "review", task: "build", revision: view.revision }, 422);
    fs.chmodSync(f.profile, 0o600);
    f.save(f.profile, { ...f.selection, output: path.join(f.base, "other") });
    await signed.call({ action: "review", task: "build", revision: view.revision }, 422);
    f.save(f.profile, f.selection);
    fs.symlinkSync(f.profile, path.join(f.output, "other.json"));
    await signed.call({ action: "review", task: "build", revision: view.revision }, 422);
    fs.unlinkSync(path.join(f.output, "other.json"));
    fs.writeFileSync(f.profile, '{"output":"ambiguous",' + JSON.stringify(f.selection).slice(1));
    await signed.call({ action: "review", task: "build", revision: view.revision }, 422);
  },
);

test(
  "Manifest creation, stale refusal and source sync pin each plan with its own rollback and receipt",
  setup,
  async (t) => {
    const f = fixture(t),
      app = await open(t, f);
    const first = await app.project();
    assert.ok(first.goWorkspace && first.configured && !first.installed);
    assert.equal(first.name, "orders");
    await app.review("sync", {}, 422);
    const create = await app.review("create");
    assert.equal(create.state, "reviewed");
    assert.deepEqual(create.added, ["billing", "carrier", "stock"]);
    assert.ok(create.files.some((x) => x.name === "go.work"));
    assert.equal(create.approval, undefined);
    assert.equal(fs.existsSync(f.output), false);
    await app.call({ action: "apply", id: create.id }, 422);
    await app.call({ action: "apply", id: create.id, confirmed: true, output: f.output }, 422);
    f.save(f.manifest, { services: f.definition.services.slice(0, 1) });
    await app.apply(create.id, 422);
    assert.equal((await app.status(create.id)).state, "rejected");
    assert.equal(fs.existsSync(f.output), false);
    f.save(f.manifest, f.definition);
    const fresh = await app.review("create");
    assert.equal((await app.apply(fresh.id)).state, "running");
    await app.apply(fresh.id, 422);
    await app.until(fresh.id, "complete");
    const installed = await app.project();
    assert.ok(installed.installed);
    const opened = await open(t, f, f.output);
    assert.equal((await opened.status(fresh.id)).state, "complete");
    const release = () => fs.readFileSync(path.join(f.output, "release.json"));
    const before = release();
    f.save(f.manifest, { services: f.definition.services.slice(0, 2) });
    const risky = await opened.review("sync");
    assert.ok(risky.risky);
    assert.deepEqual(risky.removed, ["carrier"]);
    const authored = path.join(f.output, "notes.md");
    fs.writeFileSync(authored, "Developer notes");
    await opened.apply(risky.id, 422);
    assert.deepEqual(release(), before);
    const corrected = await opened.review("sync");
    await opened.apply(corrected.id);
    const applied = await opened.until(corrected.id, "complete");
    assert.ok(/^\.kimepop-previous-[0-9]+\/workspace$/.test(applied.previous));
    assert.deepEqual(fs.readFileSync(path.join(f.base, applied.previous, "release.json")), before);
    assert.equal(fs.readFileSync(authored, "utf8"), "Developer notes");
    const refreshed = await opened.project();
    assert.deepEqual(
      refreshed.services.map((s) => s.name),
      ["billing", "stock"],
    );
    assert.notEqual(refreshed.revision, installed.revision);
    await opened.status(randomUUID(), 422);
    const same = await opened.review("sync");
    assert.deepEqual(same.files, []);
    await opened.apply(same.id, 422);
  },
);

test(
  "Launch reviews bind every selected Go owner and keep private settings outside the browser",
  setup,
  async (t) => {
    const f = fixture(t);
    f.run([f.manifest, f.output]);
    const app = await open(t, f, f.output);
    const enterprise = require("./fixtures/go-workspace-identity.cjs")(f.owner);
    const config = (name, port, db = name) =>
      f.save(path.join(f.envDir, name + ".json"), {
        ...enterprise,
        SERVICE_PURPOSE: name,
        PORT: String(port),
        JWT_AUDIENCE: f.hidden + "-" + name,
        DATABASE_URL: path.join(f.owner, db + ".db"),
      });
    const options = { services: ["stock"] };
    f.save(path.join(f.envDir, "stock.json"), {
      PORT: "47551",
      DATABASE_URL: path.join(f.owner, "stock.db"),
      JWT_AUDIENCE: f.hidden,
    });
    await app.review("up", options, 422);
    config("stock", 47551);
    config("billing", 47552);
    for (const services of [
      [],
      ["stock", "stock"],
      ["carrier"],
      ["unknown"],
      ["stock", "../billing"],
      "stock",
    ])
      await app.review("up", { services }, 422);
    await app.review("up", { ...options, envDir: f.envDir }, 422);
    const start = await app.review("up", options);
    assert.deepEqual(start.targets, ["stock"]);
    assert.deepEqual(start.ports, [{ name: "stock", port: 47551 }]);
    config("stock", 47553);
    await app.apply(start.id, 422);
    assert.equal((await app.status(start.id)).state, "rejected");
    config("billing", 47552, "stock");
    await app.review("up", { services: ["billing", "stock"] }, 422);
    fs.chmodSync(path.join(f.envDir, "stock.json"), 0o644);
    await app.review("up", options, 422);
    await app.call({ action: "stop", id: start.id, confirmed: true }, 422);
  },
);

test(
  "Only the reviewed ownership transfer moves a top-level module and carries local edits",
  setup,
  async (t) => {
    const f = fixture(t);
    f.run([f.manifest, f.output]);
    const app = await open(t, f, f.output);
    const stock = path.join(f.output, "services", "stock", "internal", "modules", "product");
    const authored = path.join(stock, "private-notes.md");
    const payload = "Private business rule";
    fs.writeFileSync(authored, payload);
    const [first, second, external] = f.definition.services;
    f.save(f.manifest, {
      services: [{ ...first, modules: {} }, { ...second, modules: first.modules }, external],
    });
    for (const extra of [
      { move: "stock/product=carrier" },
      { move: "stock/product=stock" },
      { move: "stock/unknown=billing" },
      { move: "stock/product/children=billing" },
      { move: "stock/product=billing", rename: "stock=warehouse" },
      { move: "./stock/product=billing" },
      { rename: "stock=carrier" },
    ])
      await app.review("sync", extra, 422);
    assert.equal(fs.readFileSync(authored, "utf8"), payload);
    const plan = await app.review("sync", { move: "stock/product=billing" });
    assert.equal(plan.move, "stock/product=billing");
    assert.ok(plan.risky);
    assert.deepEqual(plan.added, []);
    assert.deepEqual(plan.removed, []);
    assert.equal(fs.readFileSync(authored, "utf8"), payload);
    await app.call({ action: "apply", id: plan.id, move: plan.move, confirmed: true }, 422);
    await app.apply(plan.id);
    const receipt = await app.until(plan.id, "complete");
    const check = await app.project();
    assert.equal(check.services.find((s) => s.name === "stock").modules, 0);
    assert.equal(check.services.find((s) => s.name === "billing").modules, 1);
    assert.ok(!fs.existsSync(stock));
    assert.equal(
      fs.readFileSync(
        path.join(f.output, "services", "billing", "internal", "modules", "product", "private-notes.md"),
        "utf8",
      ),
      payload,
    );
    assert.equal(
      fs.readFileSync(path.join(f.base, receipt.previous, path.relative(f.output, authored)), "utf8"),
      payload,
    );
  },
);
