// Contract checks for the generated service, including a reviewed upgrade.
// No external service, user project or shared database is used.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { service } = require("./fixtures/workflow-service.cjs");

const file = {
  attachmentId: "example-1",
  originalName: "guide.pdf",
  storedName: "guide.pdf",
  mimeType: "application/pdf",
  url: "/guide",
  size: 4,
};
const validID = "507f1f77bcf86cd799439011";
const samples = {
  details: { type: "json", good: { rows: [true, 1, null] }, bad: [1, [], true] },
  agent: {
    type: "actor",
    good: { userId: "user-a", fullName: "Example" },
    bad: [{}, { userId: " " }, { userId: false }],
  },
  documentInfo: {
    type: "attachment",
    good: file,
    bad: [{}, ...[-2, 1.25, "1"].map((size) => ({ ...file, size }))],
  },
  moment: { type: "date", good: "2024-02-29", bad: ["2025-02-29", true, 1234, "2024-04-31T09:30:00Z"] },
  remote: { type: "objectId", good: validID, bad: [[validID], "invalid"] },
  tag: { type: "string", good: "A", options: { maxLength: 1 }, bad: ["AB"] },
  country: { type: "country", good: "TZ", bad: ["ZZ"] },
  fee: {
    type: "money",
    arg: "12,2",
    options: { minExact: "0.01", maxExact: "50.00" },
    good: { amount: "2.00", currency: "TZS" },
    bad: [
      { amount: "0.00", currency: "TZS" },
      { amount: "3.00", currency: "AAA" },
    ],
  },
  count: { type: "integer", good: 2, bad: [1.25, 9007199254740992, [2], false] },
  ratio: { type: "number", good: 0.25, bad: [[3], "", "1e1000"] },
  verified: { type: "boolean", good: false, bad: ["mistyped", []] },
};
const entries = Object.entries(samples);
const valid = Object.fromEntries(entries.map(([key, { good }]) => [key, good]));
const row = Object.fromEntries(entries.map(([key, { good }]) => [key, [good]]));

test("field settings and generated text limits count Unicode code points, including lists", async (t) => {
  const { validateOptions } = await import("../gui/web/field-options.mjs");
  const field = { type: "string", options: { minLength: 1, maxLength: 1, default: "😃" } };
  assert.doesNotThrow(() => validateOptions(field));
  assert.throws(() => validateOptions({ ...field, options: { ...field.options, default: "😃!" } }));
  const { normalizeSpec } = require("../utils/spec");
  const { generateSchema } = require("../generators/schema");
  const { withPaths } = require("../utils/modulePaths");
  const mongoose = require("mongoose");
  const sample = withPaths(
    normalizeSpec({
      name: "claim",
      fields: {
        tag: { type: "string", maxLength: 1 },
        codes: { type: "text", array: true, minLength: 2, maxLength: 3 },
      },
    }),
  );
  const source = { exports: {} };
  new Function("require", "module", generateSchema(sample))(
    (name) => (name === "mongoose" ? mongoose : require("../templates/core/schemas")),
    source,
  );
  const { claimFields } = source.exports;
  const model = mongoose.model(
    "CatalogText",
    new mongoose.Schema({ tag: claimFields.tag, codes: claimFields.codes }),
  );
  t.after(() => mongoose.deleteModel("CatalogText"));
  await new model({ tag: "😃", codes: ["😃😃"] }).validate();
  await assert.rejects(new model({ tag: "AB" }).validate());
  await assert.rejects(new model({ codes: ["😃"] }).validate());
  const { ruleFor } = require("../generators/fieldRules");
  const spec = normalizeSpec({ name: "claim", fields: { key: "objectId", when: "date" } });
  for (const f of spec.fields) {
    const validate = new Function("props", "ValidationError", ruleFor(f, "Claim"));
    validate({ key: new mongoose.Types.ObjectId(validID), when: new Date("2024-02-29T12:00:00Z") }, Error);
    if (f.type === "objectId") {
      validate({ key: { _bsontype: "ObjectID", toHexString: () => validID } }, Error);
      assert.throws(() => validate({ key: { _bsontype: "ObjectID", toHexString: () => "invalid" } }, Error));
    }
  }
});

async function verifyService(t, runtime) {
  const { field } = await import("../gui/web/design.mjs");
  const fields = entries.map(([name, info]) => ({
    ...field(name, info.type),
    arg: info.arg || "",
    ...(info.options ? { options: info.options } : {}),
  }));
  const ctx = await service(t, runtime, (m) => {
    m.fields = [
      field("label", "string", true),
      ...fields,
      { ...field("sheets", "object"), array: true, properties: fields.map((f) => ({ ...f, array: true })) },
    ];
    m.statuses = [];
    m.behavior = {};
  });
  const { request, workspace, server, root, run } = ctx;
  t.after(() => workspace.console.close());
  const create = (payload) => request("fixture", "POST", "", { label: "example", ...payload });
  const first = await create({ ...valid, sheets: [row] });
  assert.equal(first.code, 201);
  const target = "/" + first.data.claimId;
  const problems = [];
  const outcome = async (body, statuses, label) => {
    const result = await create(body);
    if (!statuses.includes(result.code)) problems.push(label + " returned " + result.code);
  };
  await outcome({ tag: "😃" }, [201], "one-character text");
  await outcome({ moment: "2024-02-29T09:30:00.123+03:00" }, [201], "leap day with offset");
  if (runtime === "node") {
    const coerced = await create({ count: "12", ratio: "0.5", verified: "false" });
    assert.equal(coerced.code, 201);
    assert.deepEqual([coerced.data.count, coerced.data.ratio, coerced.data.verified], [12, 0.5, false]);
  }
  for (const [name, { good, bad }] of entries) {
    for (const [index, value] of bad.entries()) {
      await outcome({ [name]: value }, [400, 422], name + " " + index);
      await outcome({ sheets: [{ [name]: [good, value] }] }, [400, 422], "nested list " + name + " " + index);
    }
  }
  assert.deepEqual(problems, []);
  const update = (payload) => request("fixture", "PATCH", target, { version: 1, ...payload });
  assert.ok([400, 422].includes((await update({ sheets: [{ agent: [{}] }] })).code));
  const saved = await request("fixture", "GET", target);
  assert.equal(saved.code, 200);
  assert.equal(saved.data.version, 1);
  assert.equal(saved.data.agent.userId, valid.agent.userId);
  assert.equal(saved.data.remote, validID);
  assert.equal(saved.data.sheets[0].agent[0].userId, valid.agent.userId);
  assert.equal(saved.data.sheets[0].documentInfo[0].size, file.size);
  const list = await request("fixture", "GET");
  assert.equal(list.code, 200);
  assert.equal(list.data.length, runtime === "node" ? 4 : 3, "Only valid creates should persist");
  assert.equal((await request("fixture", "GET", target, undefined, ["claim:create"])).code, 403);
  const accepted = await update({ label: "changed" });
  assert.equal(accepted.code, 200);
  assert.equal(accepted.data.version, 2);
  t.diagnostic(
    entries.reduce((n, [, { bad }]) => n + 2 * bad.length, 0) +
      " rejected creates and a rejected nested update left the original version intact.",
  );
  if (runtime !== "node") return;
  await server.stop();
  const folder = path.join(root, "src/modules/claim");
  const authored = path.join(folder, "entities/claim.js");
  fs.appendFileSync(authored, "\n// Keep this local rule location.\n");
  const text = fs.readFileSync(authored, "utf8");
  // Older generators wrote text examples for these two structured values.
  // An upgrade may correct generated fixtures without changing source examples.
  const source = path.join(folder, "claim.spec.js");
  const legacy = require(source);
  legacy.fields.agent.example = "Example agent";
  legacy.fields.documentInfo.example = "Example documentInfo";
  fs.writeFileSync(source, "module.exports = " + JSON.stringify(legacy, null, 2) + ";\n");
  const old = fs.readFileSync(source, "utf8");
  const before = workspace.read();
  const review = await workspace.review(before.revision, before.design, "upgrade");
  workspace.apply(review.id);
  run("generate");
  assert.equal(fs.readFileSync(authored, "utf8"), text);
  assert.equal(fs.readFileSync(source, "utf8"), old);
  if (process.env.KP_CATALOG_JEST === "1") {
    // Keep generated process output private. Only aggregate counts enter evidence.
    const result = spawnSync(
      process.execPath,
      [
        require.resolve("jest/bin/jest"),
        "--runInBand",
        "--no-cache",
        "--json",
        "src/modules/claim/tests/_generated",
      ],
      {
        cwd: root,
        env: ctx.env,
        timeout: 180000,
        stdio: "pipe",
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    assert.equal(result.status, 0, "generated Jest checks must pass");
    const summary = JSON.parse(result.stdout);
    assert.ok(summary.numPassedTests > 0);
    assert.equal(summary.numFailedTests, 0);
    t.diagnostic(summary.numPassedTests + " generated tests passed with legacy field examples.");
  }
  await server.start(workspace.read().design, "test", new AbortController().signal, []);
  const reopened = await request("fixture", "GET", target);
  assert.equal(reopened.code, 200);
  assert.equal(reopened.data.version, 2);
  assert.equal(reopened.data.documentInfo.size, 4);
  assert.equal((await create({ agent: { userId: "example" } })).code, 201);
  assert.ok([400, 422].includes((await create({ agent: {} })).code));
  assert.equal((await request("fixture", "GET")).data.length, 5);
}

for (const runtime of ["node", "go"])
  test(
    runtime + " generated service validates field shapes for scalar and nested lists",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
      timeout: 480000,
    },
    (t) => verifyService(t, runtime),
  );
