const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const project = require("../gui/project");
const { catalogue } = require("../gui/admin");

for (const runtime of process.env.KIMEPOP_GUI_TEST_GO ? ["node", "go"] : ["node"]) {
  const go = runtime === "go";
  const cli = go ? [process.env.KIMEPOP_GUI_TEST_GO] : [process.execPath, require.resolve("../bin/cli")];
  const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });

  test(
    runtime + " project review keeps source naming private and rejects submitted identity overrides",
    async (t) => {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-gui-identity-"));
      t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
      const root = path.join(temp, "inbox");
      run(temp, "new", "inbox", "--db", "sqlite");
      run(root, "m", "crmFeedback", "--plural", "crmReports", "-f", "topic:string!");
      // This module owns the path a new crmFeedback would infer. Reopening
      // the two actual specs must not produce a phantom route collision.
      run(root, "m", "crmFeedbackEntry", "-f", "summary:string!");
      const app = project(root, cli);
      const { revision, design } = app.read();
      const existing = design.modules.find((m) => m.name === "crmFeedback");
      assert.equal(existing.singular, undefined);
      assert.equal(existing.plural, undefined);
      assert.equal(existing.behavior?.basePath, "crm-reports");
      for (const override of [
        { plural: "complaints" },
        { singular: "complaint" },
        { basePath: "complaints" },
      ]) {
        const changed = {
          ...design,
          modules: design.modules.map((m) => (m === existing ? { ...m, ...override } : m)),
        };
        await assert.rejects(app.review(revision, changed), /naming|identity/i);
      }
      assert.equal(app.read().revision, revision);
      const { field } = await import("../gui/web/design.mjs");
      existing.fields.push(field("priority", "integer"));
      const saved = app.apply((await app.review(revision, design)).id);
      const { routes } = catalogue(fs.realpathSync(root), saved.design, "/api/v1");
      assert.ok(routes.some((r) => r.module === "crmFeedback" && r.path === "/api/v1/crm-reports"));
      assert.ok(
        routes.some((r) => r.module === "crmFeedbackEntry" && r.path === "/api/v1/crm-feedback-entries"),
      );
      if (go) {
        const file = path.join(root, "internal/modules/crmFeedback/crmFeedback.spec.json");
        const source = JSON.parse(fs.readFileSync(file, "utf8"));
        assert.equal(source.plural, "crmReports");
        assert.equal(source.basePath, undefined);
      }
    },
  );

  test(
    runtime +
      " project review adds feedback modules and children and preserves authored names on later edits",
    async (t) => {
      const { field, moduleSpec } = await import("../gui/web/design.mjs");
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-gui-feedback-"));
      t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
      const root = path.join(temp, "support");
      run(temp, "new", "support", "--db", "sqlite");
      run(
        root,
        "m",
        "inbox",
        "--singular",
        "customerNote",
        "--plural",
        "customerNotes",
        "--module-options",
        JSON.stringify({ basePath: "received-notes" }),
        "-f",
        "topic:string!",
      );
      const base = path.join(root, go ? "internal/modules" : "src/modules");
      function specFile(name) {
        const dir = path.join(base, name);
        return path.join(
          dir,
          fs.readdirSync(dir).find((file) => file.endsWith(go ? ".spec.json" : ".spec.js")),
        );
      }
      function spec(name) {
        const text = fs.readFileSync(specFile(name), "utf8");
        return JSON.parse(
          go
            ? text
            : text
                .split(/module\.exports\s*=\s*/)[1]
                .trim()
                .replace(/;$/, ""),
        );
      }
      const original = spec("inbox");
      // Preserve valid author spellings even when the new-module picker
      // accepts only letters and digits.
      original.singular = go ? "customer-note" : "customer_note";
      original.plural = go ? "customer-notes" : "customer_notes";
      original.fields.topic.example = "Preserve this";
      const text = JSON.stringify(original, null, 2);
      fs.writeFileSync(specFile("inbox"), go ? text + "\n" : "module.exports = " + text + ";\n");
      run(root, "generate");
      const app = project(root, cli);
      const { revision, design } = app.read();
      const additions = [
        ["crmFeedback", "crmFeedbackEntries", "crm-feedback-entries"],
        ["inbox/siteFeedback", "siteFeedbackEntries", "received-notes/site-feedback-entries"],
        ["crmFeedback/storeFeedback", "storeReports", "crm-feedback-entries/store-reports"],
      ];
      for (const [name] of additions) {
        const item = moduleSpec(name);
        item.fields = [field("subject", "string", true)];
        if (name === "crmFeedback/storeFeedback") item.plural = "storeReports";
        design.modules.push(item);
      }
      const review = await app.review(revision, design);
      assert.ok(review.files.some((file) => file.path.includes("/crmFeedback/")));
      assert.ok(!fs.existsSync(path.join(base, "crmFeedback")));
      assert.deepEqual(spec("inbox"), original);
      app.apply(review.id);
      const reopened = project(root, cli);
      const saved = reopened.read();
      for (const m of saved.design.modules) {
        assert.equal(m.singular, undefined);
        assert.equal(m.plural, undefined);
        m.fields.push(field("priority", "integer"));
      }
      const next = await reopened.review(saved.revision, saved.design);
      const result = reopened.apply(next.id);
      run(root, "generate");
      assert.equal(result.design.modules.length, 4);
      const records = reopened.read({ recordAccess: true });
      const { modules, routes } = catalogue(fs.realpathSync(root), records.design, "/api/v1");
      for (const [name, plural, route] of [["inbox", original.plural, "received-notes"], ...additions]) {
        const stored = spec(name);
        assert.equal(stored.plural, plural);
        assert.equal(stored.fields.priority.type, "integer");
        const entry = modules.find((m) => m.name === name);
        assert.equal(entry.base, "/api/v1/" + route);
        assert.equal(entry.idField, (name === "inbox" ? "customerNote" : name.split("/").at(-1)) + "Id");
        if (name.includes("/")) {
          const owner = name.split("/")[0];
          assert.deepEqual(entry.recordParent, {
            module: owner,
            field: owner === "inbox" ? "customerNote" : owner,
          });
        }
        assert.ok(
          routes.some((r) => r.module === name && r.path === "/api/v1/" + route),
          name + " route",
        );
      }
      const parent = spec("inbox");
      delete parent.fields.priority;
      assert.deepEqual(parent, original);
      assert.equal(spec("inbox/siteFeedback").fields.customerNote.parent, true);
      assert.equal(spec("crmFeedback/storeFeedback").fields.crmFeedback.parent, true);
      const stale = reopened.read();
      stale.design.modules.find((m) => m.name === "inbox/siteFeedback").plural = "renamedChildren";
      await assert.rejects(reopened.review(stale.revision, stale.design), /naming|identity/i);
    },
  );
}
