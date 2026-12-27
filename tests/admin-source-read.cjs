const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const project = require("../gui/project");

function sample(t, go = false) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-admin-read-")));
  const root = path.join(dir, "example");
  const before = process.env;
  process.env = { ...before, KIMEPOP_GUI_HOME: path.join(dir, "console") };
  t.after(() => {
    process.env = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  function put(name, body) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    return file;
  }
  put(
    go ? "kimepop.json" : "package.json",
    JSON.stringify({ name: "example", database: "sqlite", kimepop: { database: "sqlite" } }),
  );
  put(".kimepop/state.json", "{}");
  const spec = JSON.stringify({ name: "entry", fields: { title: { type: "string" } } });
  const definition = put(
    go ? "internal/modules/entry/entry.spec.json" : "src/modules/entry/entry.spec.js",
    go ? spec : "module.exports = " + spec + ";\n",
  );
  for (let n = 0; n < 29; n++) put("assets/" + n + ".txt", String(n).repeat(11));
  const marker = put("assets/current.txt", "one");
  const owner = project(root, []);
  const original = owner.read();
  const describe = () => owner.console.handle("admin", { action: "describe", revision: original.revision });
  return { root, marker, definition, put, describe, owner, original };
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " Records reads each revision afresh without blocking the builder on every file",
    async (t) => {
      const { owner, original, root, describe, marker, definition } = sample(t, runtime === "go");
      let active = 0,
        peak = 0;
      const files = new Map();
      const open = fs.promises.open;
      t.mock.method(fs.promises, "open", async (name, ...args) => {
        if (!String(name).startsWith(root + path.sep)) return open(name, ...args);
        files.set(name, (files.get(name) ?? 0) + 1);
        peak = Math.max(peak, ++active);
        try {
          await new Promise((resolve) => setImmediate(resolve));
          return await open(name, ...args);
        } finally {
          active--;
        }
      });
      const before = await describe();
      assert.equal(before.revision, original.revision);
      assert.ok(peak > 1 && peak <= 8, "Keep source I/O asynchronous and bounded");
      assert.equal(files.get(definition), 1);
      assert.equal(files.get(marker), 1);
      const previous = fs.statSync(marker);
      fs.writeFileSync(marker, "two");
      fs.utimesSync(marker, previous.atime, previous.mtime);
      const after = await describe();
      assert.notEqual(after.revision, before.revision);
      assert.equal(after.revision, owner.read({ recordAccess: true }).revision);
      assert.equal(
        files.get(definition),
        2,
        "A privileged read cannot reuse a public summary or a prior projection.",
      );
      assert.equal(files.get(marker), 2);
      assert.equal((await describe()).revision, after.revision);
      assert.equal(files.get(definition), 3);
    },
  );
}

for (const kind of ["replace", "add", "remove", "rewrite"]) {
  test("Records rejects a changed source tree during a read · " + kind, async (t) => {
    const { marker, describe, definition, put } = sample(t);
    const open = fs.promises.open;
    let changed = false;
    t.mock.method(fs.promises, "open", async (name, ...args) => {
      if (!changed && name === definition) {
        changed = true;
        if (kind === "replace") fs.renameSync(put("replacement", "one"), marker);
        else if (kind === "add") put("new.txt", "new");
        else if (kind === "remove") fs.unlinkSync(marker);
        else fs.writeFileSync(marker, "two");
      }
      return open(name, ...args);
    });
    await assert.rejects(describe(), /Project changed during inspection/);
    assert.ok(changed);
    assert.equal((await describe()).modules.length, 1);
  });
}

test("Records keeps the same source size and symbolic link protections as the editor", async (t) => {
  const { marker, describe, put } = sample(t);
  const large = put("large.txt", "");
  fs.truncateSync(large, (16 << 20) + 1);
  await assert.rejects(describe(), /16 MiB/);
  fs.unlinkSync(large);
  fs.symlinkSync(marker, large);
  await assert.rejects(describe(), /symbolic links/);
});

test("Records reports an unreadable file without its path and releases the other in-flight handles", async (t) => {
  const { root, marker, describe, original } = sample(t);
  const open = fs.promises.open;
  const outstanding = new Set();
  const mock = t.mock.method(fs.promises, "open", async (name, ...args) => {
    if (name === marker) throw Object.assign(new Error("Denied " + marker), { code: "EACCES" });
    const file = await open(name, ...args);
    if (String(name).startsWith(root + path.sep)) outstanding.add(file);
    return file;
  });
  await assert.rejects(describe(), (err) => {
    assert.match(err.message, /could not read.*file.*permissions/i);
    assert.ok(!err.message.includes(root));
    return true;
  });
  assert.ok(outstanding.size > 0);
  assert.ok([...outstanding].every((handle) => handle.fd === -1));
  mock.mock.restore();
  assert.equal((await describe()).revision, original.revision);
});

function gate() {
  let open;
  const wait = new Promise((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

for (const outcome of ["save", "stale", "cancel", "schema review", "files after navigation", "server status"]) {
  test(
    "A pending Records catalogue refresh preserves the next action · " + outcome,
    { timeout: 20000 },
    async (t) => {
      const { root, marker } = sample(t);
      const server = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
      t.after(() => {
        server.closeAllConnections();
        server.close();
      });
      const origin = "http://127.0.0.1:" + server.address().port;
      const post = (route, data, session = "", signal) =>
        fetch(origin + "/" + route, {
          method: "POST",
          headers: { origin, "Content-Type": "application/json", "X-Kimepop-Session": session },
          body: JSON.stringify(data),
          signal,
        });
      const choose = async () => (await (await post("choose", {})).json()).session;
      const session = await choose(),
        other = await choose();
      const read = async () => await (await post("settings", { action: "read" }, session)).json();
      const initial = await read();
      const started = gate(),
        resume = gate();
      t.after(resume.open);
      const open = fs.promises.open;
      t.mock.method(fs.promises, "open", async (file, ...args) => {
        if (file === marker) {
          started.open();
          await resume.wait;
        }
        return open(file, ...args);
      });
      const navigation = new AbortController();
      const reading = post("admin", { action: "describe" }, session, navigation.signal).then(
        (r) => r.status,
        (e) => e.name,
      );
      await started.wait;
      const checkingStatus = outcome === "files after navigation" || outcome === "server status";
      if (outcome === "files after navigation") {
        // Switching pages cancels the browser request while the catalogue
        // is still reading the selected project's files.
        navigation.abort();
        assert.equal(await reading, "AbortError");
      }
      const write = {
        action: "update",
        confirmed: true,
        revision: outcome === "stale" ? "old" : initial.revision,
        values: { LOG_LEVEL: "warn" },
      };
      // A different session never inherits a pending operator's turn.
      assert.equal((await post("settings", write, other)).status, 409);
      if (checkingStatus) assert.equal((await post("operations", { action: "status" }, other)).status, 409);
      if (outcome === "files after navigation") {
        // The notification watcher has its own retry budget. It must not
        // reserve the only waiting slot ahead of the new page.
        assert.equal((await post("operations", { action: "desktopStatus" }, session)).status, 409);
      }
      const entered = gate(),
        closed = gate();
      server.prependOnceListener("request", (req, res) => {
        req.once("end", () => setImmediate(entered.open));
        res.once("close", closed.open);
      });
      const ctrl = new AbortController();
      // A deliberately invalid review should reach normal validation after the read.
      let route = "settings", payload = write;
      if (checkingStatus) {
        route = "operations";
        payload = { action: "status" };
      } else if (outcome === "schema review") {
        route = "review";
        payload = { revision: initial.revision, inspect: "", task: "invalid" };
      }
      const following = post(route, payload, session, ctrl.signal).catch((e) => ({ status: e.name }));
      await entered.wait;
      if (outcome === "cancel") {
        ctrl.abort();
        await closed.wait;
      }
      // Only one following action can wait. There is never a second write in flight.
      assert.equal((await post("settings", write, session)).status, 409);
      resume.open();
      if (outcome !== "files after navigation") assert.equal(await reading, 200);
      const result = await following;
      assert.equal(result.status, outcome === "save" || checkingStatus ? 200 : outcome === "cancel" ? "AbortError" : 422);
      if (checkingStatus) {
        const state = await result.json();
        assert.deepEqual(state.files, []);
        assert.equal(state.server.status, "Stopped");
      }
      const current = await read();
      if (outcome === "save") {
        assert.notEqual(current.revision, initial.revision);
        assert.equal(current.values.LOG_LEVEL, "warn");
      } else assert.equal(current.revision, initial.revision);
    },
  );
}
