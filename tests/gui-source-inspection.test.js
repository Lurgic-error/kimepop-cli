const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");

function fixture(t, runtime) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-inspection-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "design");
  const cli =
    runtime === "go" ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
  const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
  run(dir, runtime === "go" ? "new" : "create-project", "design", "--db", "postgres");
  run(root, "add-module", "crmSurvey", "--fields", "rating:integer!,title:string");
  const project = require("../gui/project")(root, cli);
  const authored = path.join(
    root,
    runtime === "go"
      ? "internal/modules/crmSurvey/hooks.go"
      : "src/modules/crmSurvey/use-cases/createCrmSurvey.js",
  );
  fs.appendFileSync(authored, "\n// independent authored logic\n");
  const original = fs.readFileSync(authored);
  const { revision, design } = project.read();
  const inspect = { module: "crmSurvey", field: "rating" };
  design.modules[0].fields[0].options = { index: true };
  return { root, project, inspect, revision, design, authored, original, run };
}

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["node", "go"] : ["node"]) {
  test(
    runtime + " source inspector compares generated definitions without superseding a reviewed write",
    async (t) => {
      const { root, project, inspect, revision, design, authored, original, run } = fixture(t, runtime);
      const receipts = require("../gui/source-receipts")(project);
      const draft = { revision, design };
      const review = await receipts.review(draft);
      const result = await receipts.review({ ...draft, inspect });
      assert.equal(result.id, undefined, "An inspection cannot be applied");
      assert.deepEqual(result.inspect, inspect);
      assert.equal(result.revision, revision);
      assert.equal(result.scope, design.name);
      const generated = result.generated;
      assert.ok(generated.path.endsWith(runtime === "go" ? "module_gen.go" : "_generated/schema.js"));
      assert.match(generated.proposed, /rating/);
      assert.match(generated.proposed, /index"?\s*:\s*true/);
      assert.doesNotMatch(generated.saved, /index"?\s*:\s*true/);
      assert.ok(result.files.some((f) => f.path === generated.path && f.diff?.includes("rating")));
      assert.ok(
        result.files.some(
          (f) => f.path.endsWith(".spec." + (runtime === "go" ? "json" : "js")) && f.diff?.includes("rating"),
        ),
      );
      assert.doesNotMatch(JSON.stringify(result), /independent authored logic/);
      if (runtime === "go")
        assert.equal(result.delta.added.filter((x) => x.includes("rating") && /INDEX/.test(x)).length, 1);
      else assert.equal(result.delta, undefined, "A model index is not verified SQL");
      assert.equal(project.read().revision, revision);
      assert.equal(receipts.status(review.id).state, "ready");
      assert.equal(receipts.apply(review.id).state, "saved");
      assert.equal(receipts.apply(review.id).state, "saved");
      const next = project.read();
      assert.equal(next.design.modules[0].fields[0].options.index, true);
      assert.notEqual(next.revision, revision);
      assert.ok(fs.readFileSync(path.join(root, generated.path), "utf8").includes(generated.proposed));
      await assert.rejects(receipts.review({ ...draft, inspect }), /changed|reopen/i);
      for (let i = 0; i < 2; i++) run(root, "generate");
      assert.deepEqual(fs.readFileSync(authored), original);
      const reopened = project.read();
      const after = await receipts.review({ revision: reopened.revision, design: reopened.design, inspect });
      assert.equal(after.generated.saved, after.generated.proposed);
      assert.equal(after.files.length, 0);
    },
  );
}

test("source inspection API rejects unauthorized, stale and ambiguous identities without writing", async (t) => {
  const { project, root, inspect, design, revision, authored, original } = fixture(t, "node");
  const server = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port;
  const request = (route, data, session = "", origin = url) =>
    fetch(url + route, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", "X-Kimepop-Session": session },
      body: JSON.stringify(data),
    });
  const { session } = await (await request("/choose", {})).json();
  const draft = { design, revision, inspect };
  assert.equal((await request("/review", draft)).status, 403);
  assert.equal((await request("/review", draft, session, "https://elsewhere.invalid")).status, 403);
  for (const invalid of [
    null,
    [],
    {},
    { ...inspect, module: "missing" },
    { ...inspect, field: "unknown" },
    { ...inspect, path: "../file" },
    { ...inspect, field: "" },
    { ...inspect, field: ["rating"] },
  ]) {
    const response = await request("/review", { ...draft, inspect: invalid }, session);
    assert.equal(response.status, 422, "Reject " + JSON.stringify(invalid));
  }
  assert.equal((await request("/review", { ...draft, task: "upgrade" }, session)).status, 422);
  const sample = await request("/review", draft, session);
  assert.equal(sample.status, 200);
  const result = await sample.json();
  assert.ok(result.generated.proposed.includes("rating"));
  assert.equal(result.id, undefined);
  assert.equal(project.read().revision, revision);
  assert.deepEqual(fs.readFileSync(authored), original);
  fs.appendFileSync(authored, "// newer edit\n");
  assert.equal((await request("/review", draft, session)).status, 422);
});

test("source inspection only stages static Node declarations with comments or strict directives", (t) => {
  const { root, project } = fixture(t, "node");
  const file = path.join(root, "src/modules/crmSurvey/crmSurvey.spec.js");
  const original = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, "// source owner\n'use strict';\n" + original);
  assert.equal(project.read().design.modules[0].name, "crmSurvey");
  fs.writeFileSync(file, 'const title = "example";\n' + original);
  assert.throws(() => project.read(), /static Node/);
  fs.writeFileSync(file, "// comment\u2028const title = 'example';\n" + original);
  assert.throws(() => project.read(), /static Node/);
});

test("generated previews omit private declarations and never execute or copy arbitrary file text", () => {
  const { diffText } = require("../gui/change-review");
  const rel = "src/modules/claim/claim.spec.js";
  const wrap = (rel, text) => diffText({ rel, next: { data: Buffer.from(text) } });
  for (const value of [
    'module.exports = {"fields":{"batch":{"type":"string","inputOnly":true,"example":"hidden"}}};',
    'module.exports = {"fields":{"batch":{"type":"string","classification":"restricted","example":"hidden"}}};',
    'module.exports = {"fields":{"batch":{"type":"string","readPermission":"batch:private"}}};',
    'module.exports = {"fields":{"batch":{"type":"string","mask":"last4"}}};',
    'module.exports = {"fields":{"batch":{"type":"string","visibleWhen":{}}}};',
    'module.exports = {"fields":{"batch":{"type":"string","writePermission":"batch:private"}}};',
    'module.exports = {"fields":{"batch":{"type":"string","example":"hidden","internal":true}}};',
    'module.exports = makeSpec("hidden");',
    'const title = "local"; module.exports = {"fields":{}};',
  ])
    assert.equal(wrap(rel, value), undefined);
  assert.equal(wrap("src/modules/claim/_generated/schema.js", "// arbitrary source"), undefined);
  assert.equal(
    wrap(
      "src/modules/claim/_generated/schema.js",
      "/* kimepop:generated — do not edit. */\nprocess.exit(4);",
    ),
    undefined,
  );
});
