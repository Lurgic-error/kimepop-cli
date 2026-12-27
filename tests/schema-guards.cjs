// Real CLI + SQLite. Inject an external edit just after the host's last check.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const project = require("../gui/project");

for (const go of [true, false])
  test(
    (go ? "Go" : "Node") + " migration review binds real values, revision bytes and receipts",
    async (t) => {
      const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-schema-guards-"));
      t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
      const root = path.join(temp, "catalog");
      process.env.KIMEPOP_GUI_HOME = path.join(temp, "private");
      const file = (process.env.DATABASE_URL = path.join(root, "test.db"));
      const cli = go
        ? [process.env.KIMEPOP_GO || "kimepop-go"]
        : [process.execPath, require.resolve("../bin/cli")];
      const run = (cwd, ...args) =>
        execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, encoding: "utf8", stdio: "pipe" });
      run(temp, "new", "catalog", "--db", "sqlite");
      run(root, "m", "item", "-f", "name:string!,alias:string");
      run(root, "migrate", "create", "initial");
      run(root, "migrate", "apply");
      const db = require("better-sqlite3")(file);
      t.after(() => db.close());
      db.prepare(
        go ? "INSERT INTO kp_records VALUES(?,?,1,?)" : "INSERT INTO kp_documents VALUES(?,?,?)",
      ).run("item", "one", JSON.stringify({ _id: "one", itemId: "one", name: "private", version: 1 }));
      const update = go
        ? "UPDATE kp_records SET data=json_set(data,'$.name',?) WHERE id='one'"
        : "UPDATE kp_documents SET payload=json_set(payload,'$.name',?) WHERE record='one'";
      const shim = path.join(temp, "invoke.cjs");
      const marker = path.join(temp, "action");
      fs.writeFileSync(
        shim,
        [
          "const fs = require('node:fs');",
          "const marker = " + JSON.stringify(marker) + ";",
          "const args = process.argv.slice(2);",
          "if (fs.existsSync(marker) && fs.readFileSync(marker,'utf8')===args.join(' ')) {",
          "  fs.unlinkSync(marker);",
          "  const db = require('better-sqlite3')(process.env.DATABASE_URL);",
          "  db.prepare(" + JSON.stringify(update) + ").run('private race ' + args.join(' '));",
          "  db.close();",
          "}",
          "const cli = " + JSON.stringify(cli) + ";",
          "process.exit(require('node:child_process').spawnSync(cli[0],[...cli.slice(1),...args],{stdio:'inherit'}).status ?? 1);",
        ].join("\n"),
      );
      const host = project(root, cli);
      t.after(() => host.console.close());
      const { revisionPlan, preview, apply, status } = require("../gui/migrations")(
        root,
        [process.execPath, shim],
        host.read,
        host.console.env,
        host.console.migrationScope,
        host.console.migrationHistory,
      );
      const review = (extra) =>
        revisionPlan({ revision: host.read().revision, wholeProject: true, ...extra });
      const submit = ({ id, kind = "fields" }) => apply({ id, kind, actor: "operator", confirmed: true });
      const versions = () => fs.readdirSync(path.join(root, go ? "migrations" : "migrations/kimepop"));
      await t.test("approved field changes invalidated by new data have a definitive rejection", async () => {
        const fill = await preview({
          revision: host.read().revision,
          target: "item",
          values: [{ field: "alias", value: "fill" }],
        });
        assert.ok(fill.id);
        db.prepare(update).run("private later");
        assert.equal((await submit(fill)).status, "rejected");
        assert.equal(status({ id: fill.id }).status, "rejected");
      });
      run(root, "m", "bill", "-f", "name:string");
      await t.test("a mismatched review cannot publish a different file", () => {
        const child = spawnSync(cli[0], [...cli.slice(1), "migrate", "create", "changed"], {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, KIMEPOP_REVIEWED_REVISION: "0".repeat(64) },
        });
        if (child.status === 0)
          fs.unlinkSync(path.join(root, go ? "migrations" : "migrations/kimepop", "000002-changed.json"));
        assert.match(child.stderr, /reviewed migration changed before writing/i);
        assert.equal(versions().length, 1);
      });
      await t.test("same-count edits invalidate the preview before source creation", async () => {
        const plan = await review();
        assert.doesNotMatch(JSON.stringify(plan), /fingerprint|private/);
        db.prepare(update).run("private changed");
        assert.equal((await submit(plan)).status, "rejected");
        assert.equal(versions().length, 1);
      });
      if (versions().length !== 1) return;
      const source = await submit(await review({ fileOnly: true }));
      assert.equal(source.status, "complete");
      await t.test("apply checks the digest in its transaction", async () => {
        const next = await review();
        fs.writeFileSync(marker, "migrate apply");
        const result = await submit(next);
        assert.ok(!fs.existsSync(marker));
        assert.equal(result.status, "rejected");
        assert.match(run(root, "migrate", "status"), /pending 000002/);
      });
      if (run(root, "migrate", "status").includes("pending 000002"))
        assert.equal((await submit(await review())).status, "complete");
      await t.test("rollback checks the digest again in its transaction", async () => {
        const back = await review({ rollback: true });
        fs.writeFileSync(marker, "migrate rollback");
        const result = await submit(back);
        assert.ok(!fs.existsSync(marker));
        assert.equal(result.status, "rejected");
        assert.match(run(root, "migrate", "verify"), /verified/);
        assert.equal((await submit(await review({ rollback: true }))).status, "complete");
        assert.match(run(root, "migrate", "status"), /pending 000002/);
      });
      await t.test("lookup of a past result cannot rehydrate a stale source snapshot", async () => {
        run(root, "m", "extra", "-f", "name:string");
        assert.notEqual(host.read().revision, source.project.revision);
        assert.equal(status({ id: source.id }).project, undefined);
        assert.doesNotMatch(
          JSON.stringify(host.console.migrationHistory().list()),
          /private|fingerprint|DATABASE_URL/,
        );
      });
    },
  );
