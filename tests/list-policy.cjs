// Simulated query cursor and real generated use case. See browser/api-scope.cjs
// for the same authorization boundary over HTTP through the API Studio.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { generateUseCase } = require("../generators/useCases");
const buildMakeRepository = require("../templates/core/builders/buildMakeRepository");
const { AuthorizationError } = require("../templates/core/builders/errors/types");
const { enforcePolicy } = require("../templates/core/utils/policy");
const { runCodemods } = require("../utils/codemods/engine");
const { buildContext } = require("../utils/codemods/context");
const codemods = require("../utils/codemods");

const spec = {
  naming: { singular: "Ticket", plural: "Tickets", camelSingular: "ticket", camelPlural: "tickets" },
};
const actor = { userId: "peer" };
const rethrow = (e) => {
  throw e;
};
const stock = generateUseCase(spec, "list");

test("the generated policy guide describes visible totals and how to upgrade authored lists", () => {
  const guide = require("../generators/kimepopReference").generateKimepopReference();
  assert.doesNotMatch(guide, /apply no scope yet/);
  assert.match(guide, /findVisible/);
  assert.match(guide, /kimepop upgrade --dry-run/);
});

function fixture(t, listProjection = null) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-page-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const file = path.join(tmp, stock.file);
  fs.writeFileSync(file, stock.source);
  const trace = { closed: 0 };
  const candidates = ["other", "peer", "other", "peer", "denied"].map((owner, i) => ({
    ticketId: "T" + i,
    label: "T" + i,
    owner,
    confidential: "stored",
  }));
  const model = {
    modelName: "ticket",
    find(filter, projection) {
      trace.filter = filter;
      assert.deepEqual(
        projection,
        { confidential: 0 },
        "policy must see the same public input as a detail read",
      );
      return {
        sort(sort) {
          trace.sort = sort;
          return this;
        },
        session(session) {
          trace.session = session;
          return this;
        },
        lean() {
          return this;
        },
        maxTimeMS(value) {
          assert.ok(value > 0);
          return this;
        },
        cursor({ batchSize }) {
          assert.ok(batchSize > 0 && batchSize <= 100);
          return {
            async *[Symbol.asyncIterator]() {
              for (const { confidential, ...row } of candidates) yield row;
            },
            async close() {
              trace.closed++;
            },
          };
        },
      };
    },
    countDocuments() {
      assert.fail("No physical count in a visibility-scoped page");
    },
  };
  const repository = buildMakeRepository({
    model,
    idField: "ticketId",
    defaultProjection: { confidential: 0 },
    listProjection,
    handleRepositoryError: rethrow,
  });
  const list = (policy, repo = repository) =>
    require(file)({
      ticketRepository: repo,
      assertCanAccessTicket: policy,
      enforcePolicy,
      handleServiceError: rethrow,
    });
  return { trace, list, repository };
}

test("scoped page counts only visible rows before pagination and list projection", async (t) => {
  const { trace, list } = fixture(t, { ticketId: 1 });
  const visited = [];
  const result = await list(async (subject, row) => {
    assert.equal(subject, actor);
    assert.ok(!Object.hasOwn(row, "confidential"));
    visited.push(row.ticketId);
    if (row.owner === "denied") throw new AuthorizationError();
    return row.owner === subject.userId;
  })({ actor, filter: { status: "open" }, sort: "ticketId -label", limit: 1, page: 2 });
  assert.deepEqual(trace.filter, { status: "open", isArchived: { $ne: true } });
  assert.deepEqual(trace.sort, { ticketId: 1, label: -1 });
  assert.deepEqual(visited, ["T0", "T1", "T2", "T3", "T4"]);
  assert.equal(trace.closed, 1);
  assert.deepEqual(result, {
    data: [{ ticketId: "T3" }],
    meta: { page: 2, limit: 1, total: 2, pages: 2, hasNext: false, hasPrev: true },
  });
});

test("scoped lists truncate the legacy cursor offset and size after filtering, retaining fractional metadata", async t => {
  const { repository, trace } = fixture(t);
  const read = page => repository.findVisible({ page, limit: 1.5 }, row => row.owner === "peer");
  const first = await read(1.5);
  assert.deepEqual(first.data.map(row => row.ticketId), ["T1"]);
  assert.deepEqual(first.meta, { page: 1.5, limit: 1.5, total: 2, pages: 2, hasNext: true, hasPrev: true });
  assert.deepEqual((await read(2)).data.map(row => row.ticketId), ["T3"]);
  assert.equal(trace.closed, 2);
});

test("scoped pages preserve allow-stub, legacy null/undefined, archived and deny-all behavior", async (t) => {
  const { trace, list } = fixture(t, { owner: 0 });
  for (const verdict of [true, undefined, null]) {
    const { data, meta } = await list(() => verdict)({ includeArchived: true, limit: 999 });
    assert.deepEqual(trace.filter, {});
    assert.equal(meta.total, 5);
    assert.equal(meta.limit, 100);
    assert.equal(data.length, 5);
    assert.deepEqual(data[0], { ticketId: "T0", label: "T0" });
  }
  const denied = await list(() => {
    throw new AuthorizationError();
  })({});
  assert.deepEqual(denied, {
    data: [],
    meta: { total: 0, page: 1, limit: 25, pages: 1, hasNext: false, hasPrev: false },
  });
  assert.equal(trace.closed, 4);
});

test("policy errors abort a page, close the cursor and never fall back to a legacy unscoped query", async (t) => {
  const { trace, list } = fixture(t);
  await assert.rejects(
    list((_, row) => {
      if (row.ticketId === "T4") throw Error("policy unavailable");
      return true;
    })({ limit: 1 }),
    /policy unavailable/,
  );
  assert.equal(trace.closed, 1);
  await assert.rejects(list(undefined)({}));
  assert.equal(trace.closed, 2);
  let returnedUnfiltered = false;
  const legacy = {
    findAll() {
      returnedUnfiltered = true;
      return { data: [] };
    },
  };
  await assert.rejects(list(() => false, legacy)({ actor }));
  assert.equal(returnedUnfiltered, false);
});

test("a scoped cursor stays on the transaction and rejects an unsupported projection before any row is published", async (t) => {
  const { repository, trace } = fixture(t, "ticketId label");
  const session = { id: "read-transaction" };
  const { data, meta } = await repository.findVisible({ session, limit: 1 }, (row) => row.owner === "peer");
  assert.equal(trace.session, session);
  assert.equal(trace.closed, 1);
  assert.equal(meta.hasNext, true);
  assert.deepEqual(data, [{ ticketId: "T1", label: "T1" }]);
  await assert.rejects(repository.findVisible({}), /predicate/);
  for (const invalid of [{ label: 1, owner: 0 }, { ticketId: { $slice: 1 } }]) {
    const other = fixture(t, invalid);
    await assert.rejects(other.list(() => true)({ actor }), /inclusion or exclusion/);
    assert.equal(other.trace.filter, undefined);
  }
});

test("stock upgrade previews and scopes lists, retains authored edits and flags manual review", async (t) => {
  const mod = codemods.find((m) => m.id === "use-cases-scope-list");
  assert.ok(mod);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-list-legacy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(__dirname, "fixtures/project-3.2.0"), root, { recursive: true });
  const file = path.join(root, "src/modules/project/use-cases/listProjects.js");
  const policy = path.join(root, "src/modules/project/policies/project.policy.js");
  const authored = fs.readFileSync(policy, "utf8") + "\n// Local actor policy\n";
  fs.writeFileSync(policy, authored);
  const original = fs.readFileSync(file, "utf8").replace(/\r?\n/g, "\r\n");
  fs.writeFileSync(file, original);
  async function upgrade(dryRun = false) {
    const changes = await runCodemods([mod], buildContext(root), { phase: "code", dryRun });
    return changes.find((change) => change.file.endsWith("use-cases/listProjects.js"));
  }
  assert.equal((await upgrade(true)).status, "applied");
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal((await upgrade()).status, "applied");
  const updated = fs.readFileSync(file, "utf8");
  assert.match(updated, /assertCanAccessProject\(actor, record\)/);
  assert.doesNotMatch(updated, /(?<!\r)\n/);
  assert.equal((await upgrade()).status, "already");
  const note = "\r\n// Preserve this authored comment.\r\n";
  fs.writeFileSync(file, original + note);
  assert.equal((await upgrade()).status, "applied");
  assert.equal(fs.readFileSync(file, "utf8"), updated + note);
  assert.equal((await upgrade()).status, "already");
  const extra = original + note + "module.exports = custom;\r\n";
  fs.writeFileSync(file, extra);
  assert.equal((await upgrade()).status, "manual");
  assert.equal(fs.readFileSync(file, "utf8"), extra);
  const changed = original.replace("try {", "try {\r\n      if (!actor) throw Error('Auth required');");
  fs.writeFileSync(file, changed);
  const manual = await upgrade();
  assert.equal(manual.status, "manual");
  assert.match(manual.instructions, /assertCanAccessProject/);
  assert.equal(fs.readFileSync(file, "utf8"), changed);
  assert.equal(fs.readFileSync(policy, "utf8"), authored);

  // A stock use case alone cannot repair a controller that omits the
  // authenticated actor. Its authored call should remain untouched.
  const controller = path.join(root, "src/modules/project/controllers/listProjects.js");
  const custom = fs.readFileSync(controller, "utf8").replace("actor: httpRequest.user", "actor: null");
  fs.writeFileSync(controller, custom);
  fs.writeFileSync(file, original);
  assert.equal((await upgrade()).status, "manual");
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal(fs.readFileSync(controller, "utf8"), custom);
});
