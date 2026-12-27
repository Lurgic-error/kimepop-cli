const test = require("node:test");
const assert = require("node:assert/strict");
const { describeBehavior, patchBehavior } = require("../gui/domain-project.js");
const { validateBehavior } = require("../gui/web/domain.mjs");
const { sample } = require("./fixtures/workflow-service.cjs");

const replayAction = {
  method: "PATCH",
  path: "rename",
  event: "RENAMED",
  permission: "claim:rename",
  replaySeconds: 300,
  input: { note: { type: "string", required: true } },
  set: { evidence: "input.note" },
  from: [],
  to: [],
};

function configure(mod) {
  mod.statuses = [];
  mod.behavior = {
    idempotencySeconds: 120,
    auditTrail: true,
    customActions: { rename: structuredClone(replayAction) },
  };
}

test("designers pass opt-in retry windows to supported Go CLIs without enabling unrelated actions", async () => {
  const { commands, plan } = await import("../gui/web/design.mjs");
  const design = await sample("go");
  const [mod] = design.modules;
  configure(mod);
  for (const driver of ["sqlite", "postgres", "mysql", "mongodb"]) {
    design.database = driver;
    validateBehavior(mod, "go:" + driver);
    const argv = commands(plan(design)).find((a) => a.includes("--module-options"));
    const b = JSON.parse(argv[argv.indexOf("--module-options") + 1]);
    assert.equal(b.idempotencySeconds, 120);
    assert.equal(b.customActions.rename.replaySeconds, 300);
    delete mod.behavior.idempotencySeconds;
    validateBehavior(mod, "go:" + driver);
    mod.behavior.idempotencySeconds = 120;
  }
});

test("designers keep invalid retry settings and unsupported profiles out of generated specs", async () => {
  const [m] = (await sample("go")).modules;
  configure(m);
  m.behavior = { idempotencySeconds: 300 };
  for (const secs of [-1, 0, null, "3", true, 0.5, NaN, 2592001]) {
    m.behavior.idempotencySeconds = secs;
    assert.throws(() => validateBehavior(m, "go:mysql"), /seconds/);
  }
  m.behavior.idempotencySeconds = 2592000;
  validateBehavior(m, "go:mongodb");
  for (const driver of ["go:oracle", "go:sqlserver", "node:oracle"]) {
    assert.throws(() => validateBehavior(m, driver), /seconds/);
  }
  assert.throws(() => validateBehavior({ ...m, domain: "iam" }, "go:mysql"), /seconds/);
  for (const actions of [["create"], ["find"], ["find", "list"]]) {
    assert.throws(() => validateBehavior({ ...m, behavior: { ...m.behavior, actions } }, "go:mysql"), /Find/);
  }
});

test("existing reviewed replay windows survive unrelated edits and cannot be silently disabled", async () => {
  const design = await sample("go");
  const [mod] = design.modules;
  configure(mod);
  delete mod.behavior;
  const spec = { name: "claim", fields: { evidence: { type: "string" } }, idempotencySeconds: 90 };
  describeBehavior(spec, mod, design);
  assert.equal(mod.behavior?.idempotencySeconds, 90);
  const next = structuredClone(mod);
  next.behavior.basePath = "claims";
  patchBehavior({ mod, spec }, next, spec.fields);
  assert.equal(spec.idempotencySeconds, 90);
  delete next.behavior.idempotencySeconds;
  assert.throws(() => patchBehavior({ mod, spec }, next, spec.fields), /replay|retry/);
  next.behavior.idempotencySeconds = 50;
  assert.throws(() => patchBehavior({ mod, spec }, next, spec.fields), /replay|retry/);
  next.behavior.idempotencySeconds = 180;
  patchBehavior({ mod, spec }, next, spec.fields);
  assert.equal(spec.idempotencySeconds, 180);
});

const fs = require("node:fs");
const path = require("node:path");
const { reviewerIssuer } = require("./fixtures/reviewer-issuer.cjs");
const { generate } = require("./fixtures/workflow-service.cjs");
const disposableService = require("./fixtures/related-rules.cjs");
const skip = process.env.KP_OPERATIONS_LIVE !== "1" || !process.env.KIMEPOP_GUI_TEST_GO;
const driver = process.env.KP_RELATED_DB || "sqlite";

test(
  "stale document runtime needs a reviewed upgrade before adding retries",
  { skip, timeout: 300000 },
  async (t) => {
    // No database is opened for this source review.
    const synthetic = { driver: "mysql", uri: () => "" };
    const { workspace, root, run } = await generate(
      t,
      "go",
      (m) => {
        m.statuses = [];
        delete m.behavior;
      },
      synthetic,
    );
    t.after(() => workspace.console.close());
    const adapter = "internal/documentdb/receipts.go";
    const hook = path.join(root, "internal/modules/claim/hooks.go");
    fs.appendFileSync(hook, "\n// Retain this service policy.\n");
    const authored = fs.readFileSync(hook);
    fs.unlinkSync(path.join(root, adapter));
    const before = workspace.read();
    const proposed = structuredClone(before.design);
    proposed.modules[0].behavior = { idempotencySeconds: 120 };
    await assert.rejects(workspace.review(before.revision, proposed), /upgrade.*(retry|replay)/i);
    assert.equal(workspace.read().revision, before.revision);
    const approval = await workspace.review(before.revision, before.design, "upgrade");
    assert.ok(approval.files.some((f) => f.path === adapter));
    assert.equal(fs.existsSync(path.join(root, adapter)), false);
    workspace.apply(approval.id);
    const upgraded = workspace.read();
    const change = await workspace.review(upgraded.revision, proposed);
    workspace.apply(change.id);
    assert.equal(workspace.read().design.modules[0].behavior.idempotencySeconds, 120);
    run("generate");
    assert.ok(fs.readFileSync(hook).equals(authored), "authored hooks preserved");
    const after = workspace.read();
    const smaller = structuredClone(after.design);
    smaller.modules[0].behavior.idempotencySeconds = 90;
    await assert.rejects(workspace.review(after.revision, smaller), /replay window/);
    assert.equal(workspace.read().revision, after.revision);
  },
);

test(
  "Go " + driver + " protects the receipt, write, and audit in the same transaction",
  { skip, timeout: 480000 },
  async (t) => {
    let issue;
    const api = await disposableService(
      t,
      "go",
      (mod) => {
        configure(mod);
        mod.behavior.idempotencySeconds = 900;
        mod.behavior.customActions.note = {
          ...structuredClone(replayAction),
          path: "note",
          event: "NOTED",
          replaySeconds: 1,
        };
      },
      {
        reviewerIssuer: async (t, env) => (issue = await reviewerIssuer(t, env)),
      },
    );
    t.after(() => api.workspace.console.close());
    const { server, run, root, workspace, design } = api;
    const metadata = workspace.read().design.modules[0].behavior;
    assert.equal(metadata.idempotencySeconds, 900);
    assert.equal(metadata.customActions.rename.replaySeconds, 300);
    const spec = JSON.parse(fs.readFileSync(path.join(root, "internal/modules/openapi.json")));
    for (const [suffix, verb, window] of [
      ["", "post", 900],
      ["/{claimId}", "patch", 900],
      ["/{claimId}/rename", "patch", 300],
    ]) {
      const op = spec.paths["/api/v1/claims" + suffix][verb];
      assert.equal(op["x-replay-seconds"], window);
      assert.ok(op.parameters.some((p) => p.name === "Idempotency-Key" && p.in === "header"));
    }
    const access = ["claim:create", "claim:read", "claim:update", "claim:rename", "claim:audit"];
    async function call(method, suffix, payload, key, permissions = access, actor = "maker") {
      const res = await fetch(server.origin() + "/api/v1/claims" + suffix, {
        method,
        redirect: "error",
        headers: {
          authorization: "Bearer " + issue(actor, permissions),
          connection: "close",
          "content-type": "application/json",
          ...(key ? { "Idempotency-Key": key } : {}),
        },
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const body = await res.json();
      return { status: res.status, data: body.data };
    }
    const input = { quantity: 2, cost: "18.00", evidence: "Original" };
    const create = (key, body = input, perms = access, actor = "maker") =>
      call("POST", "", body, key, perms, actor);
    const report = (active, expired = 0) => {
      const counts = run("migrate", "receipts").toString().trim().split("\n").at(-1);
      assert.equal(counts, "active " + active + " expired " + expired);
    };
    const race = async (cb, code, n = 6) => {
      const responses = await Promise.all(Array.from({ length: n }, () => cb()));
      assert.deepEqual(
        responses.map((r) => r.status),
        Array(n).fill(code),
      );
      assert.ok(
        responses.every(
          (r) => r.data.claimId === responses[0].data.claimId && r.data.version === responses[0].data.version,
        ),
        "identical record and version",
      );
      return responses[0].data;
    };
    report(0);
    assert.equal((await create("order-1", input, ["claim:read"])).status, 403);
    const invalid = await create("order-1", { ...input, quantity: "invalid" });
    assert.ok([400, 422].includes(invalid.status), "invalid requests rejected");
    assert.equal((await create("x".repeat(201))).status, 400);
    report(0);
    const created = await race(() => create("order-1"), 201);
    assert.equal(created.version, 1);
    const item = "/" + created.claimId;
    let reads = 0;
    const history = async (count) => {
      const result = await call("GET", item + "/audit");
      assert.equal(result.status, 200);
      // Reading history produces its own narrowly scoped audit after the response snapshot.
      assert.equal(result.data.filter((row) => row.event === "CLAIM_AUDIT_READ").length, reads);
      assert.equal(
        result.data.length,
        count + reads,
        "single audit row per committed change and prior inspection",
      );
      reads++;
      assert.equal(JSON.stringify(result).includes("order-1"), false, "no raw key in visible history");
    };
    await history(1);
    for (const grant of ["claim:read", "claim:create"]) {
      const denied = await create("order-1", input, [grant]);
      assert.equal(denied.status, 403);
      assert.equal(denied.data?.claimId, undefined);
    }
    assert.equal((await create("order-1", { ...input, quantity: 4 })).status, 409);
    report(1);
    await server.stop();
    await server.start(design, "restart", new AbortController().signal, []);
    const replay = await create("order-1");
    assert.equal(replay.status, 201);
    assert.ok(replay.data.claimId === created.claimId);
    await history(1);
    const other = await create("order-1", input, access, "another");
    assert.equal(other.status, 201);
    assert.ok(other.data.claimId !== created.claimId, "another principal has a distinct request scope");
    const updated = await race(() => call("PATCH", item, { quantity: 3 }, "order-2"), 200);
    assert.equal(updated.version, 2);
    assert.equal((await create("order-1")).status, 409);
    await history(2);
    const command = (perms = access) => call("PATCH", item + "/rename", { note: "Reviewed" }, "order-3", perms);
    assert.equal((await command(["claim:read", "claim:update"])).status, 403);
    const renamed = await race(() => command(), 200);
    assert.equal(renamed.version, 3);
    assert.equal(renamed.evidence, "Reviewed");
    assert.equal((await command(["claim:read"])).status, 403);
    assert.equal((await command(["claim:rename"])).status, 403);
    assert.equal((await call("PATCH", item, { quantity: 3 }, "order-2")).status, 409);
    await history(3);
    report(4);
    assert.match(run("migrate", "prune-receipts").toString(), /pruned 0/);
    report(4);
    const collision = await Promise.all([5, 7].map((quantity) => create("order-4", { ...input, quantity })));
    assert.deepEqual(collision.map((r) => r.status).sort(), [201, 409]);
    report(5);
    assert.equal((await call("GET", item)).data.version, 3);
    await history(3);
    assert.equal((await call("PATCH", item + "/note", { note: "Final" }, "brief-action")).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 1300));
    report(5, 1);
    const preview = run("migrate", "prune-receipts", "--preview").toString();
    const review = /^review ([0-9a-f]{64})$/m.exec(preview)?.[1];
    assert.ok(review && preview.includes("prune-receipts --approve " + review));
    assert.ok(![created.claimId, "order-1", "Final", "brief-action"].some((value) => preview.includes(value)));
    const deny = (approval) => assert.throws(() => run("migrate", "prune-receipts", "--approve", approval));
    deny("0".repeat(64));
    report(5, 1);
    assert.match(run("migrate", "prune-receipts", "--approve", review).toString(), /pruned 1/);
    deny(review);
    report(5);
    assert.equal((await call("GET", item)).data.version, 4);
    await history(4);
  },
);
