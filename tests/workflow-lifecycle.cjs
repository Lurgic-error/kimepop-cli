// An archive must not count as a workflow decision. A permanent delete must
// not destroy a pending vote, including when the client supplies no version.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { service, generate, sample } = require("./fixtures/workflow-service.cjs");

const driver = process.env.KP_LIFECYCLE_DB || "sqlite";
assert.ok(["sqlite", "mysql", "mongodb", "postgres"].includes(driver));

async function fixture(t, runtime) {
  if (driver === "sqlite") return;
  if (driver === "postgres") {
    const db = await require("./fixtures/private-postgres.cjs")(t);
    await db.sql("CREATE DATABASE kp_workflow");
    return db;
  }
  return require("./fixtures/workflow-database.cjs")(t, driver, runtime);
}

function approval(mod) {
  mod.statuses.push("archived");
  mod.behavior.bulk = true;
  mod.behavior.transitions.archived = [];
  mod.behavior.workflowPolicy.guards[1].reviewers = [
    { permission: "review:legal", count: 1 },
    { permission: "review:audit", count: 1 },
  ];
}

function staleReviewRuntime(root, runtime) {
  const go = runtime === "go";
  const relative = go ? "internal/application/write.go" : "src/core/builders/buildMakeRepository.js";
  const file = path.join(root, relative);
  const contents = fs.readFileSync(file, "utf8");
  const older = go
    ? contents.replace("prior, err := storedWorkflow(previous)", "prior, err := policyHistory{}, error(nil)")
    : contents.replaceAll("await guardReviewDeletion(filter, session);", "");
  assert.notEqual(older, contents);
  fs.writeFileSync(file, older);
  return { relative, file, contents };
}

test(
  "go review regeneration checks restore and delete separately before a write",
  { skip: driver !== "sqlite" || process.env.KP_OPERATIONS_LIVE !== "1" || !process.env.KIMEPOP_GUI_TEST_GO },
  async t => {
    const { root, workspace, run } = await generate(t, "go", approval);
    const file = path.join(root, "internal/application/write.go");
    const source = fs.readFileSync(file, "utf8");
    const read = "prior, err := storedWorkflow(previous)";
    for (const condition of ["prior.Pending != nil", "prior.ArchiveStatus =="]) {
      const guard = source.indexOf(condition);
      const lookup = source.lastIndexOf(read, guard);
      assert.ok(guard > 0 && lookup > 0);
      const old = source.slice(0, lookup) + "prior, err := policyHistory{}, error(nil)" + source.slice(lookup + read.length);
      assert.ok(old.includes(read), "the other lifecycle path must still be installed");
      fs.writeFileSync(file, old);
      const before = workspace.read();
      await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*review/i);
      assert.throws(() => run("generate"), e => /upgrade.*review/i.test(String(e.stderr)));
      assert.equal(workspace.read().revision, before.revision);
      assert.equal(fs.readFileSync(file, "utf8"), old);
    }
    fs.writeFileSync(file, source);
    const installed = workspace.read();
    assert.deepEqual((await workspace.review(installed.revision, installed.design)).files, []);
    run("generate");
  },
);

const siblingCommands = [
  ["add-module", "comment", "-f", "summary:string!"],
  ["add-sub-module", "claim", "entry", "-f", "label:string!"],
  ["generate", "account"],
  ["generate"],
];

for (const args of siblingCommands) test(
  "node rejects " + args.join(" ") + " before writes when a sibling needs review protection",
  { skip: driver !== "sqlite" || process.env.KP_OPERATIONS_LIVE !== "1" },
  async t => {
    const { root, workspace, run } = await generate(t, "node", approval);
    run("add-module", "account", "-f", "label:string!");
    staleReviewRuntime(root, "node");
    // Regeneration would repair these project-level and sibling-derived files.
    // Their absence reveals a rejection that came too late to be atomic.
    const actor = path.join(root, "src/core/_generated/actorSnapshot.js");
    const grant = path.join(root, "src/modules/account/_generated/permissions.js");
    fs.unlinkSync(actor);
    fs.unlinkSync(grant);
    const before = workspace.read();
    assert.throws(() => run(...args), err => /upgrade.*review/i.test(String(err.stderr)));
    assert.equal(fs.existsSync(actor), false);
    assert.equal(fs.existsSync(grant), false);
    assert.equal(workspace.read().revision, before.revision);
  },
);

test(
  "node sibling commands still work on an old runtime without reviewer quorums",
  { skip: driver !== "sqlite" || process.env.KP_OPERATIONS_LIVE !== "1" },
  async t => {
    const { root, workspace, run } = await generate(t, "node");
    run("add-module", "account", "-f", "label:string!");
    staleReviewRuntime(root, "node");
    for (const args of siblingCommands) run(...args);
    assert.deepEqual(workspace.read().design.modules.map(m => m.name).sort(), ["account", "claim", "claim/entry", "comment"]);
  },
);

test(
  "node reviewed upgrade retains the legacy child parent repair alongside a pending field edit",
  { skip: driver !== "sqlite" || process.env.KP_OPERATIONS_LIVE !== "1" },
  async t => {
    const { field } = await import("../gui/web/design.mjs");
    const { staticNodeSpec } = require("../gui/source-inspector");
    const { root, workspace, run } = await generate(t, "node", approval);
    run("add-sub-module", "claim", "entry", "-f", "label:string!");
    const relative = "src/modules/claim/entry/entry.spec.js";
    const file = path.join(root, relative);
    const read = () => JSON.parse(staticNodeSpec(fs.readFileSync(file, "utf8")).json);
    const legacy = read();
    assert.equal(legacy.fields.claim.parent, true);
    delete legacy.fields.claim;
    fs.writeFileSync(file, "module.exports = " + JSON.stringify(legacy, null, 2) + ";\n");
    const runtime = staleReviewRuntime(root, "node");
    const before = workspace.read();
    const input = structuredClone(before.design);
    input.modules.find(m => m.name === "claim/entry").fields.push(field("note", "string"));
    const preview = await workspace.review(before.revision, input, "upgrade");
    assert.ok(preview.files.some(f => f.path === relative));
    assert.ok(preview.files.some(f => f.path === runtime.relative));
    assert.deepEqual(read(), legacy);
    assert.equal(workspace.read().revision, before.revision);
    workspace.apply(preview.id);
    const saved = read();
    assert.equal(saved.fields.claim.parent, true);
    assert.equal(saved.fields.note.type, "string");
    assert.deepEqual(saved.fields.label, legacy.fields.label);
    assert.equal(fs.readFileSync(runtime.file, "utf8"), runtime.contents);
  },
);

test(
  "go reviewed upgrade compares the IAM registry against an untouched review-workflow baseline",
  { skip: driver !== "sqlite" || process.env.KP_OPERATIONS_LIVE !== "1" || !process.env.KIMEPOP_GUI_TEST_GO },
  async t => {
    const { root, workspace, run } = await generate(t, "go", approval);
    run("add-iam");
    const registry = "internal/modules/roles/permissions.json";
    const registryFile = path.join(root, registry);
    const original = fs.readFileSync(registryFile);
    assert.ok(JSON.parse(original).includes("claim:read"));
    const { relative } = staleReviewRuntime(root, "go");
    const before = workspace.read();
    const input = structuredClone(before.design);
    const claim = input.modules.find(m => m.name === "claim");
    claim.behavior.permissions = { ...claim.behavior.permissions, read: "claim:inspect" };
    const authored = Buffer.from(JSON.stringify([...JSON.parse(original), "operator:custom"]));
    fs.writeFileSync(registryFile, authored);
    const edited = workspace.read();
    await assert.rejects(workspace.review(edited.revision, input, "upgrade"), /authored code.*permissions\.json/i);
    assert.deepEqual(fs.readFileSync(registryFile), authored);
    assert.equal(workspace.read().revision, edited.revision);
    fs.writeFileSync(registryFile, original);
    const preview = await workspace.review(before.revision, input, "upgrade");
    assert.ok(preview.files.some(f => f.path === relative));
    assert.ok(preview.files.some(f => f.path === registry));
    assert.deepEqual(fs.readFileSync(registryFile), original);
    assert.equal(workspace.read().revision, before.revision);
    workspace.apply(preview.id);
    const grants = JSON.parse(fs.readFileSync(registryFile));
    assert.ok(grants.includes("claim:inspect"));
    assert.ok(!grants.includes("claim:read"));
  },
);

async function history(runtime, db, env, id) {
  if (db?.audit) return db.audit(id);
  if (driver === "postgres") {
    const query = runtime === "go"
      ? "SELECT event->>'eventName' AS action FROM kp_audit WHERE id=$1 ORDER BY action"
      : "SELECT payload::jsonb->>'action' AS action FROM kp_documents WHERE payload::jsonb->>'entityId'=$1 ORDER BY action";
    return (await db.sql(query, [id], "kp_workflow")).map(row => row.action);
  }
  const { DatabaseSync } = require("node:sqlite");
  const client = new DatabaseSync(env.DATABASE_URL, { readOnly: true });
  try {
    const query = runtime === "go"
      ? "SELECT json_extract(event,'$.eventName') AS action FROM kp_audit WHERE id=? ORDER BY action"
      : "SELECT json_extract(payload,'$.action') AS action FROM kp_documents WHERE json_extract(payload,'$.entityId')=? ORDER BY action";
    return client.prepare(query).all(id).map(row => row.action);
  } finally {
    client.close();
  }
}

for (const runtime of ["node", "go"]) {
  const live = process.env.KP_OPERATIONS_LIVE === "1" && (runtime === "node" || process.env.KIMEPOP_GUI_TEST_GO);
  test(
    runtime + " requires archive protection even when review deletion guards are installed",
    { skip: !live || driver !== "sqlite" },
    async t => {
      const { root, workspace, run } = await generate(t, runtime, approval);
      const go = runtime === "go";
      const file = path.join(root, go ? "internal/application/workflow_policy.go" : "src/core/utils/workflow.js");
      const source = fs.readFileSync(file, "utf8");
      const older = source.replace(go
        ? ' || action == "archive" || action == "restore"'
        : " || record.isArchived !== previous.isArchived", "");
      assert.notEqual(older, source);
      fs.writeFileSync(file, older);
      const before = workspace.read();
      await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*review/i);
      assert.throws(() => run("generate"), err => /upgrade.*review/i.test(String(err.stderr)));
      assert.equal(workspace.read().revision, before.revision);
    },
  );
  test(
    runtime + " blocks IAM installation before writes when a sibling needs review protection",
    { skip: !live || driver !== "sqlite" },
    async t => {
      const { root, workspace, run } = await generate(t, runtime, approval);
      staleReviewRuntime(root, runtime);
      const before = workspace.read();
      assert.throws(() => run("add-iam"), err => /upgrade.*review/i.test(String(err.stderr)));
      for (const name of ["users", "roles", "sessions", "auth"]) {
        const modules = runtime === "go" ? "internal/modules" : "src/modules";
        assert.equal(fs.existsSync(path.join(root, modules, name)), false, name + " should not have been created");
      }
      assert.equal(workspace.read().revision, before.revision);
    },
  );
  test(
    runtime + " reviewed upgrade stages lifecycle protection before adding the first review module",
    { skip: !live || driver !== "sqlite" },
    async t => {
      const { root, workspace } = await generate(t, runtime);
      const custom = path.join(root, runtime === "go" ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js");
      fs.appendFileSync(custom, "\n// Preserve the existing claim rule.\n");
      const authored = fs.readFileSync(custom);
      const { file, relative, contents } = staleReviewRuntime(root, runtime);
      const before = workspace.read();
      const { modules:[appeal] } = await sample(runtime);
      appeal.name = "appeal";
      approval(appeal);
      const input = structuredClone(before.design);
      input.modules.push(appeal);
      await assert.rejects(workspace.review(before.revision, input), /upgrade.*review/i);
      assert.equal(workspace.read().revision, before.revision);
      const preview = await workspace.review(before.revision, input, "upgrade");
      assert.ok(preview.files.some(f => f.path === relative));
      assert.ok(preview.files.some(f => f.path.includes("/modules/appeal/")));
      assert.equal(workspace.read().revision, before.revision);
      workspace.apply(preview.id);
      assert.equal(fs.readFileSync(file, "utf8"), contents);
      assert.deepEqual(fs.readFileSync(custom), authored);
      const after = workspace.read();
      const saved = after.design.modules.find(m => m.name === "appeal");
      assert.deepEqual(saved.behavior.workflowPolicy.guards[1].reviewers, appeal.behavior.workflowPolicy.guards[1].reviewers);
      assert.equal((await workspace.review(after.revision, after.design)).files.length, 0);
    },
  );

  for (const name of ["appeal", "claim/entry"]) test(
    runtime + " rejects review workflow " + name + " before writing an orphan spec on an old runtime",
    { skip: !live || driver !== "sqlite" },
    async t => {
      const { root, workspace, run } = await generate(t, runtime);
      staleReviewRuntime(root, runtime);
      const before = workspace.read();
      const { plan, commands } = await import("../gui/web/design.mjs");
      const design = await sample(runtime);
      const appeal = structuredClone(design.modules[0]);
      approval(appeal);
      design.modules.push(appeal);
      appeal.name = name;
      const command = commands(plan(design)).at(-1);
      assert.throws(() => run(...command), err => /upgrade.*review/i.test(String(err.stderr)));
      const directory = path.join(root, runtime === "go" ? "internal/modules" : "src/modules", name);
      assert.equal(fs.existsSync(directory), false, name + " should not have been created");
      assert.equal(workspace.read().revision, before.revision);
    },
  );
  test(
    runtime + " blocks review generation on an old lifecycle runtime until a reviewed upgrade",
    { skip: !live || driver !== "sqlite" },
    async (t) => {
      const go = runtime === "go";
      const { root, workspace, run } = await generate(t, runtime, approval);
      const hooks = path.join(root, go ? "internal/modules/claim/hooks.go" : "src/modules/claim/policies/claim.policy.js");
      fs.appendFileSync(hooks, "\n// preserve the claim check\n");
      const custom = fs.readFileSync(hooks);
      const { file: location, relative: file, contents } = staleReviewRuntime(root, runtime);
      const before = workspace.read();
      await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*review/i);
      assert.throws(() => run("generate"), (err) => /upgrade.*review/i.test(String(err.stderr)));
      assert.equal(workspace.read().revision, before.revision);
      const upgrade = await workspace.review(before.revision, before.design, "upgrade");
      assert.ok(upgrade.files.some((f) => f.path === file));
      assert.equal(workspace.read().revision, before.revision);
      workspace.apply(upgrade.id);
      assert.equal(fs.readFileSync(location, "utf8"), contents);
      assert.deepEqual(fs.readFileSync(hooks), custom);
      const after = workspace.read();
      assert.equal((await workspace.review(after.revision, after.design)).files.length, 0);
      run("generate");
      assert.deepEqual(fs.readFileSync(hooks), custom);
    },
  );

  test(
    runtime + " " + driver + " protects pending reviews through archive and deletion",
    { skip: !live },
    async (t) => {
      const db = await fixture(t, runtime);
      const { request, grant, design, env, server } = await service(t, runtime, approval, db);
      const reason = "reviewed";
      const submit = async () => {
        const row = { cost: "10.01", quantity: 1, verified: true, signedRef: "signed", evidence: "proof" };
        const result = await request("maker", "POST", "", row);
        assert.equal(result.code, 201);
        const id = "/" + result.data.claimId;
        assert.equal((await request("maker", "PATCH", id + "/status", { status: "submitted" })).code, 200);
        assert.equal((await vote(id, "legal")).code, 200);
        return id;
      };
      const vote = (id, role) =>
        request(role, "PATCH", id + "/status", { status: "approved", reason }, [...grant, "review:" + role]);
      const remove = (id) => request("operator", "DELETE", id, { reason }, grant);
      const archive = (id) => request("operator", "PATCH", id + "/archive", { reason }, grant);
      const read = async (id) => (await request("operator", "GET", id)).data;

      const first = await submit();
      const second = await submit();
      const before = [await read(first), await read(second)];
      assert.equal(before[0].status, "submitted");
      assert.equal(before[0].version, 3);
      assert.deepEqual([(await archive(first)).code, (await remove(second)).code], [409, 409]);
      const batch = { ids: [first.slice(1), second.slice(1)], reason };
      assert.equal((await request("operator", "PATCH", "/bulk/archive", batch, grant)).code, 409);
      assert.equal((await request("operator", "DELETE", "/bulk", batch, grant)).code, 409);
      await server.stop();
      await server.start(design, "test", new AbortController().signal, []);
      assert.deepEqual([await read(first), await read(second)], before);
      for (const id of batch.ids) {
        assert.deepEqual(await history(runtime, db, env, id), [
          "CLAIM_CREATED", "CLAIM_STATUS_CHANGED", "CLAIM_WORKFLOW_REVIEWED",
        ]);
      }

      // The original vote remains valid. A deliberate return through an
      // allowed workflow edge can also end the review without approving it.
      assert.equal((await vote(first, "audit")).code, 200);
      assert.equal((await read(first)).status, "approved");
      assert.equal(
        (await request("operator", "PATCH", second + "/status", { status: "returned", reason }, grant)).code,
        200,
      );
      assert.equal((await read(second)).status, "returned");
      assert.equal((await archive(second)).code, 200);
      assert.equal((await remove(second)).code, 200);
    },
  );
}
