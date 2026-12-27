const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { fixture } = require("./fixtures/database-review.cjs");
const { host, privateHome } = require("./fixtures/source-history.cjs");
const { staticNodeSpec } = require("../gui/source-inspector");
const sourceHistory = require("../gui/source-history");

const endpoint = "/source/history";
function privateComparison(result) {
  assert.doesNotMatch(
    JSON.stringify(result),
    /crmSurvey|rating|manualNote|private-user|module\.exports|\.json|\.spec|[a-f0-9]{64}|[\/\\]/,
  );
  return result.comparison;
}

for (const runtime of process.env.KIMEPOP_GO ? ["node", "go"] : ["node"]) {
  test(
    runtime + " compares three versions of a public declaration without exposing any source",
    async (t) => {
      const { root } = fixture(t, runtime, "index-pair", "sqlite");
      privateHome(t, path.dirname(root));
      const app = await host(root);
      t.after(app.close);
      const { id, files } = await app.plan();
      const saved = await app.request("/apply", { id });
      const rel = files.find((f) => f.path.includes("crmSurvey.spec.")).path;
      const file = path.join(root, rel);
      const previous = path.join(root, saved.backup, rel);
      const reviewed = fs.readFileSync(file, "utf8");
      const spec = JSON.parse(runtime === "go" ? reviewed : staticNodeSpec(reviewed).json);
      const number = Object.keys(spec.fields).length;
      assert.equal(spec.fields.rating.index, true);
      spec.fields.manualNote = { type: "text", index: true };
      const write = () =>
        fs.writeFileSync(file, (runtime === "go" ? "" : "module.exports = ") + JSON.stringify(spec));
      write();
      const reopened = await host(root);
      t.after(reopened.close);
      const compare = async () => privateComparison(await reopened.request(endpoint, { id, page: 0 }));
      const result = await compare();
      assert.equal(result.total, files.length);
      const changed = result.rows.find((row) => row.current === "changed");
      assert.equal(changed.backup, "verified");
      assert.equal(changed.action, "update");
      assert.deepEqual(changed.definition, {
        previous: { fields: number, indexed: 0 },
        reviewed: { fields: number, indexed: 1 },
        current: { fields: number + 1, indexed: 2 },
      });
      assert.equal(result.rows.filter((row) => row.current === "reviewed").length, result.rows.length - 1);
      assert.ok(fs.readFileSync(file, "utf8").includes("manualNote"));
      spec.fields.manualNote.default = "private-user";
      write();
      assert.equal((await compare()).rows.find((row) => row.current === "changed").definition, undefined);
      fs.copyFileSync(previous, file);
      assert.equal((await compare()).rows.find((row) => row.current === "previous").number, changed.number);
      fs.writeFileSync(file, reviewed);
      fs.appendFileSync(previous, "private-user");
      const invalid = (await compare()).rows.find((row) => row.number === changed.number);
      assert.equal(invalid.current, "reviewed");
      assert.equal(invalid.backup, "unverified");
      assert.equal(invalid.definition, undefined);
      assert.equal(fs.readFileSync(file, "utf8"), reviewed);
      await reopened.request(endpoint, { id, page: 0 }, 403, "");
      for (const input of [
        { id, page: "0" },
        { id, page: -1 },
        { id, page: null },
        { id, page: 0, rel },
        { page: 0 },
        { id, page: 1.1 },
        { id, page: 524288 },
        { id, page: 0, before: id },
        { id: randomUUID(), page: 0 },
      ])
        await reopened.request(endpoint, input, 422);
      assert.equal((await reopened.request(endpoint)).items.length, 1);
    },
  );
}

test("history compares additions and removals by stable review position with bounded pages", (t) => {
  const { root } = fixture(t, "node", "index-pair", "sqlite");
  privateHome(t, path.dirname(root));
  const ledger = sourceHistory(root);
  const id = randomUUID();
  const changes = Array.from({ length: 27 }, (_, i) => {
    const entry = { data: Buffer.from("private-user" + i), mode: 0o600 };
    return { rel: "private-user-" + i, old: i % 2 ? entry : null, next: i % 2 ? null : entry };
  });
  ledger.begin(id, "generate", changes);
  const pages = [0, 1, 2].map((page) => privateComparison(ledger.read({ id, page })));
  assert.deepEqual(
    pages.map((p) => p.rows.length),
    [12, 12, 3],
  );
  const rows = pages.flatMap((p) => p.rows);
  assert.deepEqual(
    rows.map((r) => r.number),
    changes.map((_, i) => i + 1),
  );
  assert.deepEqual(rows[0], { number: 1, action: "add", current: "previous", backup: "none" });
  assert.deepEqual(rows[1], { number: 2, action: "remove", current: "reviewed", backup: "unverified" });
  assert.throws(() => ledger.read({ id, page: 3 }));
  assert.equal(ledger.read({ id }).item.state, "unconfirmed");
});
