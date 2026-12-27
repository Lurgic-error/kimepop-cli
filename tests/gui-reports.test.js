const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const reports = require("../gui/reports");
const fixture = (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-report-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const mod = {
    name: "product",
    base: "/api/v1/products",
    idField: "productId",
    statuses: ["draft", "live"],
    fields: [
      { name: "tier", type: "enum", arg: "gold,silver" },
      { name: "tags", type: "enum", arg: "gold,silver", array: true },
      { name: "note", type: "string" },
    ],
  };
  const route = { module: "product", method: "GET", path: mod.base, permission: "product:read" };
  const def = {
    name: "Product tiers",
    group: "tier",
    scope: "all",
    from: "2026-03-08",
    to: "2026-03-08",
    status: "",
  };
  const row = {
    productId: "a1",
    createdAt: "2026-03-08T23:59:59Z",
    status: "draft",
    tier: "gold",
    isArchived: false,
    note: "not-for-export",
  };
  const state = {
    stateDir,
    scope: "first",
    owner: "tenant-user",
    mod,
    route,
    rows: [
      row,
      { ...row, productId: "a2", tier: "silver", isArchived: true },
      { ...row, productId: "a3", createdAt: "2026-03-09T00:00:00Z" },
    ],
    check: () => {},
    fetch: async (r, q) => {
      assert.equal(r, route);
      const all = state.rows.filter((v) => q.includeArchived === "true" || !v.isArchived);
      const start = (q.page - 1) * q.limit;
      return {
        status: state.status || 200,
        body: {
          data: all.slice(start, start + Number(q.limit)),
          meta: { page: Number(q.page), total: state.total ?? all.length },
        },
      };
    },
  };
  const call = (operation, d = {}) => reports(state, { operation, ...d });
  const save = async (definition = def) =>
    call("save", { version: (await call("list")).version, id: randomUUID(), definition });
  return { call, save, row, state, def };
};
test("reports bind exact UTC groups and downloads to authorized records across every page", async (t) => {
  const { call, save, row, state, def } = fixture(t);
  const list = await call("list");
  assert.deepEqual([list.active, list.archived], [2, 1]);
  assert.deepEqual(Object.keys(list.groups), ["month", "status", "tier"]);
  const { report } = await save();
  const result = await call("run", { reportId: report.id });
  assert.deepEqual(result.groups, [
    { label: "gold", count: 1 },
    { label: "silver", count: 1 },
  ]);
  assert.equal(result.matched, 2);
  assert.equal(result.inspected, 3);
  const download = () => call("export", { reportId: report.id, snapshot: result.snapshot });
  const { csv } = await download();
  assert.match(csv, /gold,1\r\n/);
  assert.doesNotMatch(csv, /productId|not-for-export|a1/);
  state.rows[0] = { ...row, productId: "b3" };
  await assert.rejects(download(), /changed/);
  state.rows = Array.from({ length: 101 }, (_, i) => ({ ...row, productId: "r" + i }));
  const trend = await save({ ...def, name: "Trend", group: "month", scope: "active", status: "draft" });
  assert.deepEqual((await call("run", { reportId: trend.report.id })).groups, [
    { label: "2026-03", count: 101 },
  ]);
  const stage = await save({ ...def, name: "Stage", group: "status", status: "live" });
  assert.equal((await call("run", { reportId: stage.report.id })).matched, 0);
});
test("reports reject unauthorized or ambiguous reads and never silently sample", async (t) => {
  const { call, save, state, def, row } = fixture(t);
  const { report } = await save();
  const run = () => call("run", { reportId: report.id });
  for (const patch of [
    { scope: "other" },
    { group: "note" },
    { group: "tags" },
    { group: "toString" },
    { status: "bad" },
    { from: "2026-02-29" },
    { from: "2026-03-09" },
    { field: "note" },
  ])
    await assert.rejects(save({ ...def, ...patch }));
  state.rows = [{ ...row, tier: undefined }];
  await assert.rejects(run(), /unavailable|missing/i);
  state.rows = [row, row];
  await assert.rejects(run(), /changed|duplicate/i);
  state.rows = Array.from({ length: 51 }, (_, i) => ({ ...row, productId: "varying-" + i }));
  const read = state.fetch;
  state.fetch = async (r, q) => {
    const value = await read(r, q);
    if (q.page === "2") state.rows[0] = { ...state.rows[0], tier: "silver" };
    return value;
  };
  await assert.rejects(run(), /changed/);
  state.fetch = read;
  state.rows = Array.from({ length: 501 }, (_, i) => ({ ...row, productId: "too-many-" + i }));
  await assert.rejects(run(), /500/);
  state.status = 403;
  await assert.rejects(call("list"), /access/i);
  await assert.rejects(run(), /access/i);
  state.status = 200;
  state.mod.domain = "iam";
  await assert.rejects(call("list"), /collection/i);
  state.mod.domain = "";
  state.check = () => {
    throw Error("Scope changed");
  };
  await assert.rejects(run(), /Scope changed/);
});
test("report definitions are private, revision checked and recoverable without resending", async (t) => {
  const { call, state, def } = fixture(t);
  const { version } = await call("list");
  const id = randomUUID();
  const save = () => call("save", { version, id, definition: def });
  const { report } = await save();
  assert.equal((await call("status", { id })).state, "saved");
  await assert.rejects(save(), /changed|applied/);
  const next = await call("list");
  assert.equal(next.reports.length, 1);
  const file = path.join(state.stateDir, fs.readdirSync(state.stateDir)[0]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /not-for-export|productId|tenant-user/);
  const safe = fs.readFileSync(file, "utf8");
  const bad = JSON.parse(safe);
  bad.reports[0].definition.credentials = "hidden";
  fs.writeFileSync(file, JSON.stringify(bad));
  await assert.rejects(call("list"), /stored reports/i);
  fs.writeFileSync(file, safe);
  fs.linkSync(file, file + ".extra");
  await assert.rejects(call("list"), /stored reports/i);
  fs.unlinkSync(file + ".extra");
  state.owner = "other";
  assert.equal((await call("list")).reports.length, 0);
  await assert.rejects(call("run", { reportId: report.id }));
  state.owner = "tenant-user";
  const edit = await call("save", {
    version: next.version,
    id: randomUUID(),
    reportId: report.id,
    definition: { ...def, name: "Revised" },
  });
  assert.equal(edit.report.definition.name, "Revised");
  const del = { version: (await call("list")).version, id: randomUUID(), reportId: report.id };
  await assert.rejects(call("remove", del));
  await call("remove", { ...del, confirmed: true });
  assert.equal((await call("status", del)).state, "removed");
  assert.equal((await call("list")).reports.length, 0);
});
