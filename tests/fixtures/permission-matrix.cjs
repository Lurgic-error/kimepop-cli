const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { example, go } = require("./permission-examples.cjs");

function matrixFixture(t, runtime) {
  const f = example(t, runtime, true);
  const relative = (runtime === "go" ? "internal/" : "src/") + "modules/roles/seed/roles.json";
  const file = path.join(f.root, relative);
  const roles = [];
  const write = (rows) => fs.writeFileSync(file, typeof rows === "string" ? rows : JSON.stringify(rows));
  function addIAM() {
    f.run("add-iam");
    roles.push(...JSON.parse(fs.readFileSync(file)));
    assert.equal(roles.length, 1);
    assert.equal(roles[0].name, "administrator");
  }
  function customize() {
    roles.push(
      { name: "private reader label", description: "private role details", permissions: ["inventory:*"] },
      { name: "query only", permissions: ["stock:query"] },
      { name: "merged grants", permissions: ["inventory:read", "stock:query"] },
      { name: "administrator copy", permissions: [] },
    );
    write(roles);
  }
  function compare(result, routes) {
    const [header, ...lines] = f.run("permissions", "matrix").split("\n");
    assert.equal(header, "role\tmodule\taction\tpermission\troute grant");
    const cli = lines.map((line) => line.split("\t"));
    const covered = routes.filter((r) => r.example);
    assert.ok(covered.length > 10);
    assert.equal(result.roles, roles.length);
    assert.equal(result.excluded, routes.length - covered.length);
    assert.equal(result.seed, roles.length ? relative : null);
    assert.equal(result.rows.length, covered.length * (roles.length || 1));
    const expected = [];
    for (const route of covered) {
      const { action, required } = route.example;
      for (const [i, role] of (roles.length ? roles : [null]).entries()) {
        const match = cli.find(
          ([name, key, op, permission]) =>
            name === (role ? JSON.stringify(role.name) : "-") &&
            key === route.module &&
            op === action &&
            permission === required.join(" + "),
        );
        assert.ok(match, "CLI declaration for " + route.id);
        expected.push({
          role: role ? (i === 0 ? "administrator" : "Role " + (i + 1)) : null,
          module: route.module,
          action,
          required,
          decision: match[4],
        });
      }
    }
    const sort = (rows) =>
      rows
        .map((row) => JSON.stringify([row.role, row.module, row.action, row.required, row.decision]))
        .sort();
    assert.deepEqual(sort(result.rows), sort(expected));
    assert.ok(!JSON.stringify(result).includes(f.root));
    assert.doesNotMatch(
      JSON.stringify(result),
      /private reader|private role|query only|merged grants|administrator copy|:assigned:|:audit|:export|\/files|:reviewAccess/,
    );
    return expected.length;
  }
  return { ...f, roles, file, relative, write, addIAM, customize, compare };
}
module.exports = { matrixFixture, go };
