const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { unzipSync } = require("fflate");
const host = require("../gui/server");
const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
const record = "project.kimepop.json";
const product = (graph, service) => graph.resources.find((m) => m.service === service && m.name === "product");

async function workspace(runtime) {
  const { starter, readDesign, plan } = await import("../gui/web/design.mjs");
  const { architectureFor } = await import("../gui/web/project-model.mjs");
  const d = { ...starter(), name: "catalog", runtime, database: "sqlite", nodeDatabase: "sqlite" };
  // The same module key and local field IDs in both services must not be enough
  // to move a domain assignment between owners.
  d.modules[2] = { ...structuredClone(d.modules[0]), service: "vendors" };
  const a = (d.architecture = architectureFor(d));
  a.services.find((s) => s.name === "catalog").domains = ["Inventory", "Purchasing"];
  a.services.find((s) => s.name === "vendors").domains = ["Listings"];
  product(a, "catalog").logicalDomain = "Inventory";
  product(a, "vendors").logicalDomain = "Listings";
  const body = plan(readDesign(JSON.stringify(d)));
  assert.deepEqual(body.architecture, a);
  return body;
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-logical-domain-"));
  const previous = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(dir, "home");
  t.after(() => {
    if (previous === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function client(origin) {
  return (route, body = {}, session = "") =>
    fetch(origin + route, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        "X-Kimepop-Session": session,
        Connection: "close",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
}

async function unpack(response, destination, expected) {
  assert.equal(response.status, 200, "workspace ZIP");
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
  assert.deepEqual(JSON.parse(Buffer.from(files["catalog/" + record])), expected);
  for (const [name, bytes] of Object.entries(files)) {
    assert.ok(
      name.startsWith("catalog/") &&
        !name.includes("..") &&
        !name.includes("\\") &&
        !name.includes(".gui-backups"),
    );
    const file = path.join(destination, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
}

async function consoleFor(t, destination) {
  const root = path.join(destination, "catalog");
  const server = await host({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const post = client("http://127.0.0.1:" + server.address().port);
  const open = async (expected) => {
    const choice = await post("/choose");
    assert.equal(choice.status, 200);
    const { session } = await choice.json();
    assert.ok(session);
    const call = async (route, body = {}, code = 200) => {
      const response = await post(route, body, session);
      assert.equal(response.status, code, route);
      if (code === 200) return response.json();
      return response.text();
    };
    const { revision, architecture, services } = await call("/project");
    assert.deepEqual(architecture, expected);
    const graph = await call("/architecture", { revision });
    assert.equal(graph.persisted, true);
    assert.equal(graph.drift, false);
    assert.deepEqual(graph.architecture, expected);
    return {
      revision,
      services,
      call,
      review: (architecture, status) =>
        call(
          "/review",
          { revision, task: "workspace", design: { operation: "architecture", architecture } },
          status,
        ),
      apply: (review, status) => call("/apply", { id: review.id }, status),
      run: (verb, data) => call("/service", { action: "operations", verb, ...data }),
      download: (id) => post("/service", { action: "operations", verb: "download", id }, session),
    };
  };
  return { root, open, post };
}

async function generate(post, body, destination) {
  for (const value of ["Missing", "Listings", null]) {
    const invalid = structuredClone(body);
    product(invalid.architecture, "catalog").logicalDomain = value;
    const result = await post("/generate", invalid);
    assert.ok([400, 422].includes(result.status), "reject invalid membership before returning a ZIP");
    await result.arrayBuffer();
  }
  await unpack(await post("/generate", body), destination, body.architecture);
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " native designer archive preserves service-local logical domains on reimport",
    { skip: !go },
    async (t) => {
      const dir = fixture(t);
      const child = spawn(go, ["gui", "--designer", "--port", "0"], {
        cwd: dir,
        env: { ...process.env, KIMEPOP_NODE_CLI: require.resolve("../bin/cli") },
        stdio: ["ignore", "pipe", "ignore"],
      });
      const done = once(child, "exit");
      t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await done;
      });
      const [line] = await once(child.stdout, "data", { signal: AbortSignal.timeout(15000) });
      const origin = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      assert.ok(origin);
      const body = await workspace(runtime);
      await generate(client(origin), body, dir);
      await (await consoleFor(t, dir)).open(body.architecture);
    },
  );
}

async function exported(project) {
  const selection = project.services.map((s) => s.name);
  const scope = { revision: project.revision, selection };
  const review = await project.run("plan", { ...scope, task: "export", environment: "development" });
  const { id } = await project.run("commit", { ...scope, id: review.id, confirmed: true });
  for (let tries = 0; tries < 200; tries++) {
    const status = await project.run("status", { id });
    if (status.state !== "Running") {
      assert.equal(status.state, "Passed", "full workspace export");
      return project.download(id);
    }
    await delay(50);
  }
  assert.fail("Workspace export did not finish");
}

function sources(root) {
  const files = [
    "services.json",
    ...fs
      .readdirSync(path.join(root, "services"), { recursive: true })
      .map((file) => path.join("services", file)),
  ];
  const snapshot = new Map();
  for (const file of files.sort()) {
    const name = path.join(root, file);
    if (fs.statSync(name).isFile())
      snapshot.set(file, createHash("sha256").update(fs.readFileSync(name)).digest("hex"));
  }
  return snapshot;
}

for (const runtime of ["go", "node"]) {
  test(
    runtime +
      " source workspace reviews, backs up and reopens per-owner logical domains without editing services",
    async (t) => {
      const dir = fixture(t);
      const source = path.join(dir, "original");
      const body = await workspace(runtime);
      const original = body.architecture;
      const { post, root, open } = await consoleFor(t, source);
      await generate(post, body, source);
      const expectedFiles = sources(root);
      const recordFile = path.join(root, record);
      const backupFolder = path.join(root, ".kimepop", ".gui-backups");
      const before = fs.readFileSync(recordFile);
      const current = await open(original);
      const next = structuredClone(original);
      product(next, "catalog").logicalDomain = "Purchasing";
      for (const value of ["Unknown", "Listings", "purchasing", null]) {
        const invalid = structuredClone(original);
        product(invalid, "catalog").logicalDomain = value;
        await current.review(invalid, 422);
      }
      const dangling = structuredClone(original);
      dangling.services.find((s) => s.name === "vendors").domains = [];
      await current.review(dangling, 422);
      const peer = await current.call("/service", { name: "vendors", revision: current.revision });
      const denied = await post(
        "/review",
        {
          task: "workspace",
          revision: current.revision,
          design: { operation: "architecture", architecture: next },
        },
        peer.session,
      );
      assert.ok([403, 422].includes(denied.status), "a member session cannot modify its parent workspace");
      await denied.arrayBuffer();

      // Keep an actual pending review in a second console. A competing save
      // changes only membership, so revision protection must include the map.
      const older = await (await consoleFor(t, source)).open(original);
      const unassigned = structuredClone(original);
      delete product(unassigned, "vendors").logicalDomain;
      const pending = await older.review(unassigned);
      const stage = await current.review(next);
      assert.deepEqual(stage.files, [{ path: record, action: "Update" }]);
      assert.ok(fs.readFileSync(recordFile).equals(before));
      assert.equal(fs.existsSync(backupFolder), false);
      const saved = await current.apply(stage);
      assert.notEqual(saved.revision, current.revision);
      assert.deepEqual(saved.architecture, next);
      assert.deepEqual(JSON.parse(fs.readFileSync(recordFile)), next);
      assert.equal(saved.backup, ".kimepop/.gui-backups/" + stage.id);
      assert.ok(fs.readFileSync(path.join(root, saved.backup, record)).equals(before));
      assert.match(await older.apply(pending, 422), /changed on disk/);
      assert.match(await older.review(unassigned, 422), /changed on disk/);
      assert.deepEqual(fs.readdirSync(backupFolder).sort(), [".gitignore", stage.id]);
      assert.equal(fs.readFileSync(path.join(backupFolder, ".gitignore"), "utf8"), "*\n");
      assert.deepEqual(sources(root), expectedFiles);

      const fresh = await (await consoleFor(t, source)).open(next);
      const copy = path.join(dir, "export");
      await unpack(await exported(fresh), copy, next);
      const reopened = await (await consoleFor(t, copy)).open(next);
      const clear = structuredClone(next);
      delete product(clear, "vendors").logicalDomain;
      await reopened.apply(await reopened.review(clear));
      await (await consoleFor(t, copy)).open(clear);
      const imported = await consoleFor(t, copy);
      const corrupt = path.join(imported.root, record);
      product(clear, "vendors").logicalDomain = "Purchasing";
      const invalid = JSON.stringify(clear);
      fs.writeFileSync(corrupt, invalid);
      const refused = await imported.post("/choose");
      assert.equal(refused.status, 422);
      await refused.arrayBuffer();
      assert.equal(fs.readFileSync(corrupt, "utf8"), invalid, "do not rewrite invalid assignments on open");
      assert.deepEqual(JSON.parse(fs.readFileSync(recordFile)), next);
    },
  );
}
