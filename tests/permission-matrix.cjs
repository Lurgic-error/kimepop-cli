const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const project = require("../gui/project");
const { matrixFixture, go } = require("./fixtures/permission-matrix.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime +
      " saved role matrix matches actual CLI grants without disclosing custom labels or changing source",
    {
      skip: runtime === "go" && !go,
      timeout: 240000,
    },
    async (t) => {
      const f = matrixFixture(t, runtime);
      const host = project(f.root, f.cli);
      f.cleanup.push(() => host.console.close());
      const call = (d) => host.console.handle("admin", d);
      const describe = () => call({ action: "describe", permissionExamples: true });
      const request = ({ archiveScope, revision }) => ({
        action: "permissionMatrix",
        archiveScope,
        revision,
      });
      let matches = 0;
      async function check() {
        const info = await describe();
        const data = request(info);
        const result = await call(data);
        assert.equal(result.revision, info.revision);
        matches += f.compare(result, info.routes);
        assert.equal(host.read().revision, info.revision);
        return { result, data };
      }
      const empty = await check();
      assert.ok(empty.result.rows.every((row) => row.decision === "unassigned" && row.role === null));
      f.addIAM();
      const stock = await check();
      assert.ok(stock.result.rows.every((row) => row.decision === "allow" && row.role === "administrator"));
      f.customize();
      const { result, data } = await check();
      const query = result.rows.filter((row) => row.action === "byTitle");
      assert.deepEqual(
        query.map((row) => row.decision),
        ["allow", "deny", "deny", "allow", "deny"],
      );
      assert.ok(query.every((row) => row.required.join(" + ") === "stock:query + inventory:read"));
      const denied = async (input) =>
        assert.rejects(
          call(input),
          (error) =>
            !error.message.includes(f.root) &&
            !/private reader|private role|query only|merged grants|administrator copy|hidden label/i.test(
              error.message,
            ) &&
            /source|service|scope|seed|matrix|session|regenerate|project|permission|refresh/i.test(
              error.message,
            ),
        );
      await denied(stock.data);
      for (const bad of [
        { archiveScope: "" },
        { revision: "old" },
        { grants: ["*"] },
        { module: "claim" },
        { actor: "hidden label" },
        { role: "administrator" },
        { seed: "other.json" },
        { argv: [] },
        { route: "GET /api/v1/users" },
      ])
        await denied({ ...data, ...bad });
      const copy = { ...f.roles[0], description: "modified" };
      f.write([copy]);
      assert.ok((await call(request(await describe()))).rows.every((row) => row.role === "Role 1"));
      f.write([]);
      if (runtime === "go") {
        // The Go seed checker accepts an explicit empty list, unlike Node.
        const cli = new Set(f.run("permissions", "matrix").split("\n").slice(1));
        const report = await call(request(await describe()));
        assert.equal(report.roles, 0);
        assert.equal(report.seed, f.relative);
        assert.ok(report.rows.length > 10);
        for (const { role, module, action, required, decision } of report.rows) {
          assert.equal(role, null);
          assert.equal(decision, "unassigned");
          assert.ok(cli.has(["-", module, action, required.join(" + "), decision].join("\t")));
          matches++;
        }
      } else {
        await denied(request(await describe()));
      }
      for (const bad of [
        [copy, copy],
        [copy, { ...copy, name: "Administrator" }],
        [{ name: "hidden label", permissions: [], inherits: ["administrator"] }],
        [{ name: "hidden label", permissions: ["bad grant"] }],
        [{ name: "hidden label", permissions: "*" }],
        '[{"name":"hidden label","permissions":[],"permissions":["*"]}]',
        'module.exports = [{name:"hidden label"}]',
        "null",
      ]) {
        f.write(bad);
        await denied(request(await describe()));
      }
      fs.unlinkSync(f.file);
      await denied(request(await describe()));
      f.write(f.roles);
      const mirror = path.join(f.dir, "shared-role-input.json");
      fs.linkSync(f.file, mirror);
      await denied(request(await describe()));
      fs.unlinkSync(mirror);
      if (runtime === "go") {
        f.write([{ name: "hidden label", permissions: ["nonexistent:read"] }]);
        await denied(request(await describe()));
        f.write([f.roles[0]]);
        const registry = path.join(f.root, "internal/modules/roles/permissions.json");
        const original = fs.readFileSync(registry);
        fs.writeFileSync(registry, '"*"');
        await denied(request(await describe()));
        fs.writeFileSync(registry, original);
        f.write(f.roles);
      }
      const rel =
        runtime === "go"
          ? "internal/modules/note/module_gen.go"
          : "src/modules/note/_generated/permissions.js";
      const file = path.join(f.root, rel);
      const source = fs.readFileSync(file, "utf8");
      const changed = source.replaceAll("note:read", "other:read");
      assert.notEqual(changed, source);
      fs.writeFileSync(file, changed);
      await denied(request(await describe()));
      fs.writeFileSync(file, source);
      assert.equal(host.read().revision, data.revision);
      if (runtime === "node") {
        const spec = f.spec("claim");
        const original = fs.readFileSync(spec, "utf8");
        const marker = path.join(f.dir, "never-created");
        fs.appendFileSync(spec, "\nrequire('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'x');\n");
        await assert.rejects(async () => call(request(await describe())));
        assert.equal(fs.existsSync(marker), false);
        fs.writeFileSync(spec, original);
      }
      assert.equal(host.read().revision, data.revision);
      t.diagnostic(matches + " matrix decisions matched independent " + runtime + " CLI output");
    },
  );
