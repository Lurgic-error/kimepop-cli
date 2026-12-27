const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setup, marker, field, files, userFile } = require("./workspace-preview-fixture.cjs");

const hidden = (value) =>
  assert.ok(!JSON.stringify(value).includes(marker), "Authored text leaked into a generated preview");
const request = ({ plan, revision, selectionScope }, index, page = 0) => ({
  id: plan.id,
  revision,
  selectionScope,
  index,
  page,
});

test(
  "direct Go inspection and review cannot include authored comments from a generated context",
  {
    skip: !process.env.KIMEPOP_GO,
  },
  async (t) => {
    const { root, cli } = require("./fixtures/database-review.cjs").fixture(t, "go", "index-pair", "sqlite");
    const files = ["internal/modules/crmSurvey/module_gen.go", "internal/domain/crmSurvey/entity_gen.go"];
    for (const rel of files) fs.appendFileSync(path.join(root, rel), "\n// " + marker + "\n");
    const service = require("../gui/project")(root, cli);
    const { revision, design } = service.read();
    const survey = design.modules.find((m) => m.name === "crmSurvey");
    const rating = survey.fields.find((f) => f.name === "rating");
    rating.options = { ...rating.options, index: true };
    const selection = { module: "crmSurvey", field: "rating" };
    for (const result of [
      await service.inspect(revision, design, selection),
      await service.review(revision, design),
    ]) {
      hidden(result);
      const generated = result.files.find((row) => row.path === files[0]);
      assert.match(generated.diff, /rating/);
      assert.match(generated.diff, /index/);
      assert.equal(generated.comparison, "fields");
      const domain = result.files.find((row) => row.path === files[1]);
      assert.equal(domain.diff, undefined);
      assert.equal(domain.comparison, "summary");
    }
    assert.equal(service.read().revision, revision);
    assert.ok(files.every((rel) => fs.readFileSync(path.join(root, rel), "utf8").includes(marker)));
  },
);

test("comparison spans account for exact bytes, line breaks, additions, removals, metadata and binary content", () => {
  const { compare } = require("../gui/workspace-preview");
  const file = (text) => ({ data: Buffer.from(text) });
  const old = file("α\nold\nkeep\nsame\nend");
  const next = file("α\nnew\nkeep\nthere\nend");
  const changed = compare({ old, next });
  assert.deepEqual(changed.saved, { bytes: old.data.length, lines: 5, from: 2, to: 4 });
  assert.deepEqual(changed.proposed, { bytes: next.data.length, lines: 5, from: 2, to: 4 });
  assert.deepEqual(compare({ old }).proposed, null);
  assert.deepEqual(compare({ next }).saved, null);
  assert.deepEqual(compare({ next: file("a\nb\n") }).proposed, { bytes: 4, lines: 2, from: 1, to: 2 });
  assert.deepEqual(compare({ old: file("\0abc") }).saved, { bytes: 4 });
  assert.deepEqual(compare({ next: file("") }).proposed, { bytes: 0, lines: 0 });
  assert.equal(compare({ old, next: { ...old, mode: 0o600 } }).metadataOnly, true);
});

test(
  "mixed service review describes every generated change and pages only checked declarations without saving",
  {
    skip: !process.env.KIMEPOP_GO,
    timeout: 240000,
  },
  async (t) => {
    const app = await setup(t);
    const before = app.snapshot();
    const result = await app.review();
    const { plan, revision, selectionScope } = result;
    hidden(plan);
    assert.equal(plan.revision, revision);
    assert.equal(plan.selectionScope, selectionScope);
    assert.ok(plan.files.length > 8);
    for (const row of plan.files) {
      assert.ok(row.preview, "Missing comparison for " + row.path);
      if (row.action !== "Add") assert.equal(row.preview.saved.bytes, fs.statSync(app.file(row.path)).size);
      if (row.action !== "Remove") assert.ok(row.preview.proposed.bytes > 0);
      assert.ok(!Object.values(userFile).includes(row.path));
    }
    const large = plan.files.find((row) => row.path === files.document);
    assert.ok(large.preview.saved.bytes > 1 << 20);
    assert.ok(large.preview.saved.from > 0);
    assert.ok(large.preview.proposed.to <= large.preview.proposed.lines);
    assert.equal(large.diff, undefined);
    for (const owner of app.services) {
      const index = plan.files.findIndex((f) => f.path === files[owner]);
      const row = plan.files[index];
      assert.equal(row.preview.kind, "fields");
      assert.equal(row.preview.count, app.count);
      assert.match(row.diff, /line000/);
      assert.ok(row.preview.pages >= 2);
      const all = [];
      for (let page = 0; page < row.preview.pages; page++) {
        const input = request(result, index, page);
        const response = await app.call("sourcePreview", input);
        hidden(response);
        for (const [key, value] of Object.entries(input)) assert.equal(response[key], value);
        assert.equal(response.pages, row.preview.pages);
        assert.equal(response.count, app.count);
        assert.ok(Buffer.byteLength(response.diff) <= 65536);
        if (page === 0) assert.equal(response.diff, row.diff);
        all.push(...response.diff.match(/line\d{3}/g));
      }
      assert.deepEqual(
        all,
        Array.from({ length: app.count }, (_, i) => field(i)),
      );
    }
    assert.equal((await app.request("/apply/status", { id: plan.id })).state, "ready");
    assert.equal(app.snapshot(), before);
    assert.equal(fs.existsSync(app.file(".kimepop/.gui-backups")), false);
  },
);

test(
  "a private module and authored work remain hidden even if generated declarations look public",
  { timeout: 160000 },
  async (t) => {
    const app = await setup(t, "node");
    app.edit("orders", (s) => {
      s.fields.extraPrivate = {
        type: "string",
        classification: "restricted",
        readPermission: "order:privateRead",
        writePermission: "order:privateWrite",
        mask: "redact",
      };
    });
    const result = await app.review();
    hidden(result.plan);
    assert.doesNotMatch(JSON.stringify(result.plan.files), /extraPrivate|order:private|line000/);
    const index = result.plan.files.findIndex((f) => f.path === files.orders);
    assert.equal(result.plan.files[index].preview.kind, "restricted");
    assert.equal(result.plan.files[index].diff, undefined);
    await app.call("sourcePreview", request(result, index), 422);
    assert.ok(fs.readFileSync(app.file(userFile.orders), "utf8").includes(marker));
    // A path alone cannot authorize replacement when authored work takes the
    // place of a generated schema. Decline the review before writing anything.
    fs.writeFileSync(app.file(files.orders), "module.exports = { note: '" + marker + "' };\n");
    const before = app.snapshot();
    const conflict = await app.request(
      "/review",
      {
        task: "workspace",
        revision: (await app.call("read")).revision,
        design: { operation: "regenerate", selection: ["orders"] },
      },
      422,
    );
    hidden(conflict);
    assert.match(conflict, /authored code/);
    assert.equal(app.snapshot(), before);
  },
);

test(
  "page lookup refuses other sessions, unknown ordinals, changed source and revoked reviews",
  { timeout: 240000 },
  async (t) => {
    const app = await setup(t, "node");
    const first = await app.review();
    const index = first.plan.files.findIndex((row) => row.path === files.orders);
    const payload = request(first, index);
    const lookup = (data, status) => app.call("sourcePreview", data, status);
    hidden(await lookup(payload));
    for (const change of [
      { id: "wrong" },
      { revision: "other" },
      { selectionScope: undefined },
      { selectionScope: "other" },
      { path: files.orders },
      { page: -1 },
      { page: 1.5 },
      { page: 99999 },
      { page: "0" },
      { index: -1 },
      { index: 10000 },
      { index: [index] },
      { index: String(index) },
    ])
      hidden(await lookup({ ...payload, ...change }, 422));
    const { session } = await app.request("/service", { revision: first.revision, name: "orders" });
    for (const token of ["", session])
      await app.request("/service", { action: "operations", verb: "sourcePreview", ...payload }, 403, token);
    const { session: another } = await app.request("/choose");
    await app.request("/service", { action: "operations", verb: "sourcePreview", ...payload }, 422, another);
    await app.request("/apply/cancel", { id: first.plan.id });
    hidden(await lookup(payload, 422));
    const second = await app.review();
    const third = await app.review();
    hidden(await lookup(request(second, index), 422));
    hidden(await lookup(request(third, index)));
    fs.appendFileSync(app.file(userFile.orders), "\n// another edit\n");
    hidden(await lookup(request(third, index), 422));
  },
);

test(
  "a byte-identical replacement cannot inherit source preview or application authority",
  { timeout: 180000 },
  async (t) => {
    const app = await setup(t, "node");
    const result = await app.review();
    const index = result.plan.files.findIndex((row) => row.path === files.orders);
    assert.equal(result.plan.selectionScope, result.selectionScope);
    await app.call("sourcePreview", request(result, index));
    const original = app.file("services/orders");
    const moved = path.join(app.root, "prior-folder");
    fs.renameSync(original, moved);
    fs.cpSync(moved, original, { recursive: true });
    assert.equal((await app.call("read")).revision, result.revision);
    const before = app.snapshot();
    await app.call("sourcePreview", request(result, index), 422);
    await app.request("/apply", { id: result.plan.id }, 422);
    assert.equal(app.snapshot(), before);
    assert.equal((await app.request("/apply/status", { id: result.plan.id })).state, "rejected");
    await app.call("sourcePreview", request(result, index), 422);
  },
);
