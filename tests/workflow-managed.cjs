// Cross-runtime tests for explicit, reviewed graph and policy edits. Nothing
// from the selected project can execute during CLI inspection or publication.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { testEnvironment } = require("../scripts/verify-gui.cjs");
const go = process.env.KIMEPOP_GUI_TEST_GO;
const node = [process.execPath, require.resolve("../bin/cli.js")];
const initial = {
  name: "ticket",
  fields: { quantity: { type: "integer" }, proof: { type: "string" } },
  statuses: ["draft", "review", "approved", "returned"],
  initialStatus: "draft",
  transitions: {
    draft: ["review", "returned"],
    review: ["approved", "returned"],
    approved: [],
    returned: ["draft"],
  },
  permissions: { read: "desk:read" },
  customActions: {
    accept: {
      from: ["review"],
      to: ["approved"],
      method: "PATCH",
      path: "accept",
      permission: "desk:approve",
      event: "ACCEPTED",
    },
  },
  workflowPolicy: {
    version: 1,
    rules: [{ id: "positive", onWrite: true, condition: { field: "quantity", op: "gt", value: "0" } }],
    guards: [{ from: "draft", to: "review", reason: true, required: ["proof"] }],
  },
};
function setup(t, runtime, spec = initial) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-flow-")));
  t.after(() => fs.rmSync(base, { force: true, recursive: true }));
  const root = path.join(base, "desk"),
    isGo = runtime === "go";
  const cli = isGo ? [go] : node;
  const file = isGo ? "internal/modules/ticket/ticket.spec.json" : "src/modules/ticket/ticket.spec.js";
  const pathOf = (rel) => path.join(root, rel);
  function put(name, text) {
    fs.mkdirSync(path.dirname(pathOf(name)), { recursive: true });
    fs.writeFileSync(pathOf(name), typeof text === "string" ? text : JSON.stringify(text));
  }
  if (isGo) put("kimepop.json", { name: "desk", database: "sqlite" });
  else {
    put("package.json", { name: "desk", kimepop: { database: "sqlite" } });
    put("kimepop.config.js", 'require("node:fs").writeFileSync("unexpected","never-run");');
    fs.mkdirSync(pathOf("src/core"), { recursive: true });
  }
  put(".kimepop/state.json", {});
  const encode = (value) =>
    isGo
      ? JSON.stringify(value, null, 2) + "\n"
      : '/* keep this */\n"use strict";\nmodule.exports = ' + JSON.stringify(value, null, 2) + ";\n";
  const read = (name) => fs.readFileSync(pathOf(name), "utf8");
  put(file, encode(spec));
  fs.chmodSync(pathOf(file), 0o640);
  const env = testEnvironment(process.env, base);
  const invoke = (ok, ...args) => {
    const result = spawnSync(cli[0], [...cli.slice(1), "workflow", ...args], {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 60000,
    });
    assert.equal(result.error, undefined);
    assert.ok(result.status !== null, "workflow command completed");
    assert.ok(
      ![root, "never-run", "private-sample"].some((text) => (result.stdout + result.stderr).includes(text)),
      "private diagnostics",
    );
    assert.equal(
      result.status === 0,
      ok,
      args[0] + " " + args[1] + " " + (ok ? result.stderr : "should refuse"),
    );
    assert.equal(fs.existsSync(pathOf("unexpected")), false);
    return ok ? result.stdout : result.stderr;
  };
  const json = (...args) => JSON.parse(invoke(true, ...args));
  const show = () => json("show", "ticket", "--managed");
  const name = "../proposal.json";
  const save = (doc) => put(name, doc);
  const setArgs = ["set", "ticket", name, "--managed"];
  const review = () => json(...setArgs, "--dry-run");
  const approve = (digest) => json(...setArgs, "--approve", digest);
  const deny = (...extra) => invoke(false, ...setArgs, ...extra);
  const backups = () =>
    fs
      .readdirSync(pathOf(".kimepop/.gui-backups"), { withFileTypes: true })
      .filter((f) => f.isDirectory())
      .map((f) => f.name);
  return { root, file, put, encode, read, pathOf, invoke, json, show, save, review, approve, deny, backups };
}
function proposal(document) {
  const next = structuredClone(document);
  next.transitions.draft = ["review"];
  Object.assign(next.workflowPolicy, {
    version: 2,
    migrateFrom: 1,
    finalStatuses: ["approved"],
    calendar: { weekdays: [1, 2, 3, 4, 5] },
  });
  next.workflowPolicy.guards[0].permission = "desk:submit";
  next.workflowPolicy.guards.push({
    from: "review",
    to: "returned",
    independent: true,
    reason: true,
    permission: "desk:return",
  });
  return next;
}
for (const runtime of ["node", "go"]) {
  const options = { timeout: 180000, skip: runtime === "go" && !go };
  test(
    runtime + " managed workflow round-trips action ownership, advanced guards, backups and no-op edits",
    options,
    (t) => {
      const f = setup(t, runtime);
      const raw = f.read(f.file);
      const doc = f.show();
      assert.equal(doc.format, "kimepop.workflow.v1");
      assert.equal(doc.runtime, runtime);
      assert.equal(doc.module, "ticket");
      assert.equal(doc.service, "desk");
      assert.deepEqual(doc.statuses, initial.statuses);
      assert.deepEqual(doc.managed, ["approved"]);
      assert.deepEqual(doc.owners, { approved: ["accept"] });
      assert.deepEqual(doc.workflowPolicy, initial.workflowPolicy);
      const check = (from, to) => f.json("check", "ticket", from, to, "--managed");
      const owned = check("review", "approved");
      assert.equal(owned.changeStatus, false);
      assert.deepEqual(owned.actions, ["accept"]);
      assert.equal(owned.runtimeAuthorizationRequired, true);
      assert.deepEqual(check("draft", "review").guard, initial.workflowPolicy.guards[0]);
      const next = proposal(doc);
      f.save(next);
      f.deny();
      const preview = f.review();
      assert.equal(preview.changed, true);
      assert.match(preview.approval, /^[0-9a-f]{64}$/);
      assert.deepEqual(preview.before, doc);
      assert.deepEqual(preview.after, next);
      assert.equal(f.review().approval, preview.approval);
      assert.equal(f.read(f.file), raw);
      assert.equal(fs.existsSync(f.pathOf(".kimepop/.gui-backups")), false);
      const saved = f.approve(preview.approval);
      assert.equal(saved.status, "updated");
      assert.match(saved.backup, /^\.kimepop\/\.gui-backups\/[\da-f-]{36}$/);
      assert.equal(f.read(path.join(saved.backup, f.file)), raw);
      assert.equal(f.backups().length, 1);
      if (process.platform !== "win32") assert.equal(fs.statSync(f.pathOf(f.file)).mode & 0o777, 0o640);
      assert.equal(f.read(f.file).includes("desk:read"), true);
      if (runtime === "node") assert.ok(f.read(f.file).startsWith('/* keep this */\n"use strict";\n'));
      const after = f.show();
      assert.notEqual(after.revision, doc.revision);
      assert.deepEqual({ ...after, revision: doc.revision }, next);
      assert.deepEqual(check("review", "returned").guard, next.workflowPolicy.guards[1]);
      f.invoke(false, "check", "ticket", "draft", "returned", "--managed");
      f.deny("--approve", preview.approval);
      f.save(after);
      const same = f.review();
      assert.equal(same.changed, false);
      assert.equal(f.approve(same.approval).status, "unchanged");
      assert.equal(f.backups().length, 1);
    },
  );
  test(
    runtime + " managed workflow rejects stale, ambiguous and weakened proposals without writes",
    options,
    (t) => {
      const f = setup(t, runtime);
      const raw = f.read(f.file);
      const doc = f.show();
      const next = proposal(doc);
      f.save(next);
      const code = f.review().approval;
      f.deny("--approve", "0".repeat(64));
      f.deny("--approve", code, "--approve", code);
      f.deny("--dry-run", "--approve", code);
      f.deny("--dry-run", "--managed");
      f.invoke(false, "set", "ticket", "../proposal.json", "--approve", code);
      f.invoke(false, "show", "ticket", "--managed", "--approve", code);
      f.invoke(false, "check", "ticket", "review", "approved", "--managed", "extra");
      f.save(JSON.stringify(next, null, 2));
      f.deny("--approve", code);
      f.save(next);
      const hook =
        runtime === "node" ? "src/modules/ticket/policies/local.js" : "internal/modules/ticket/hooks.go";
      f.put(hook, "// edited after review\n");
      f.deny("--approve", code);
      for (const mutate of [
        (x) => (x.module = "other"),
        (x) => (x.service = "another"),
        (x) => (x.managed = []),
        (x) => (x.owners.approved = []),
        (x) => (x.workflowPolicy = null),
        (x) => (x.workflowPolicy.version = 1),
        (x) => (x.workflowPolicy.migrateFrom = 0),
        (x) => delete x.workflowPolicy.guards[0].required,
        (x) => (x.workflowPolicy.guards[0].reason = false),
        (x) => (x.workflowPolicy.rules[0].condition.value = "-1"),
        (x) => (x.workflowPolicy.guards[1].required = ["private-sample"]),
        (x) => (x.workflowPolicy.guards[1].sideEffect = "private-sample"),
        (x) => x.transitions.draft.push("approved"),
        (x) => (x.transitions.review = ["returned"]),
        (x) => delete x.transitions.returned,
        (x) => x.transitions.review.push("returned"),
        (x) => (x.Transitions = x.transitions),
      ]) {
        const bad = structuredClone(next);
        mutate(bad);
        f.save(bad);
        f.deny("--dry-run");
      }
      f.save(JSON.stringify(next).replace('"version":2', '"version":1,"version":2'));
      f.deny("--dry-run");
      f.save(next.transitions);
      f.invoke(false, "set", "ticket", "../proposal.json");
      assert.equal(f.read(f.file), raw);
      assert.equal(fs.existsSync(f.pathOf(".kimepop/.gui-backups")), false);
    },
  );
}

for (const runtime of ["node", "go"]) {
  const options = { timeout: 140000, skip: runtime === "go" && !go };
  test(
    runtime + " managed workflow preserves explicit state locks and active or paused service deliveries",
    options,
    (t) => {
      const spec = structuredClone(initial);
      delete spec.customActions;
      spec.managedStatuses = ["approved"];
      const f = setup(t, runtime, spec);
      const locked = f.json("check", "ticket", "review", "approved", "--managed");
      assert.equal(locked.changeStatus, false);
      assert.deepEqual(locked.actions, []);
      const next = proposal(f.show());
      delete next.workflowPolicy.finalStatuses;
      f.save(next);
      const link = {
        ...require("./fixtures/service-links.json").integrations[0],
        source: "desk",
        sourceModule: "ticket",
        trigger: "changeStatus",
        transition: ["draft", "returned"],
        mappings: [{ from: "proof", to: "reference", required: true, type: "string", transform: "copy" }],
      };
      const installed = "integrations/contracts.json";
      for (const enabled of [true, false]) {
        f.put(installed, { version: 1, service: "desk", integrations: [{ ...link, enabled }] });
        assert.match(f.deny("--dry-run"), /deliveries|Architecture/i);
      }
      f.put(installed, {
        version: 1,
        service: "desk",
        integrations: [{ ...link, transition: ["draft", "review"] }],
      });
      const intact = f.read(installed);
      f.approve(f.review().approval);
      assert.equal(f.read(installed), intact);
      assert.deepEqual(f.show().managed, ["approved"]);
      assert.equal(f.json("check", "ticket", "review", "approved", "--managed").changeStatus, false);
    },
  );
  test(
    runtime + " managed workflow adds a first policy and keeps nested reviewer requirements",
    options,
    (t) => {
      const source = structuredClone(initial);
      delete source.workflowPolicy;
      delete source.customActions;
      delete source.transitions;
      const f = setup(t, runtime, source);
      const doc = f.show();
      assert.equal(doc.workflowPolicy, null);
      assert.equal(doc.transitions, null);
      doc.transitions = structuredClone(initial.transitions);
      doc.workflowPolicy = {
        version: 1,
        migrateFrom: 0,
        finalStatuses: ["approved"],
        rules: [
          {
            id: "ready",
            condition: {
              all: [
                { field: "quantity", op: "gt", value: "0" },
                { field: "proof", op: "present" },
              ],
            },
          },
        ],
        guards: [
          {
            from: "review",
            to: "approved",
            reason: true,
            independent: true,
            rule: "ready",
            reviewers: [
              { permission: "desk:sign", count: 2 },
              { permission: "desk:verify", count: 1 },
            ],
            parallel: true,
          },
        ],
      };
      f.save(doc);
      const first = f.review();
      assert.ok(first.changed);
      f.approve(first.approval);
      const existing = f.show();
      assert.deepEqual(existing.workflowPolicy, doc.workflowPolicy);
      const old = f.read(f.file);
      const change = structuredClone(existing);
      change.workflowPolicy.version = 2;
      change.workflowPolicy.migrateFrom = 1;
      change.workflowPolicy.guards[0].reviewers[0].count = 1;
      f.save(change);
      f.deny("--dry-run");
      assert.equal(f.read(f.file), old);
      assert.equal(f.backups().length, 1);
    },
  );
  test(
    runtime + " managed approval cannot be reused for a replacement checkout or hard-linked declaration",
    options,
    (t) => {
      if (process.platform === "win32") return t.skip("requires POSIX link and rename fixtures");
      const f = setup(t, runtime);
      const source = f.pathOf(f.file),
        other = f.root + "-original";
      const stamp = new Date(1700000000000);
      for (const file of fs.readdirSync(f.root, { recursive: true }))
        fs.utimesSync(f.pathOf(file), stamp, stamp);
      f.save(proposal(f.show()));
      const code = f.review().approval;
      fs.renameSync(f.root, other);
      fs.cpSync(other, f.root, { recursive: true, preserveTimestamps: true });
      for (const file of fs.readdirSync(f.root, { recursive: true })) {
        fs.chmodSync(f.pathOf(file), fs.statSync(path.join(other, file)).mode & 0o777);
        fs.utimesSync(f.pathOf(file), stamp, stamp);
      }
      f.deny("--approve", code);
      assert.equal(fs.existsSync(f.pathOf(".kimepop/.gui-backups")), false);
      fs.linkSync(source, f.root + "-hardlink.json");
      f.deny("--dry-run");
    },
  );
}
