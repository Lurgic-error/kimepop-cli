import test from "node:test";
import assert from "node:assert/strict";
import { blank, moduleSpec, field, plan, referenceDetails } from "../gui/web/design.mjs";
import { applyBehavior } from "../gui/web/domain.mjs";
for (const runtime of ["node", "go"])
  for (const database of ["sqlite", "postgres"]) {
    test(
      runtime + " " + database + " preserves storage and identifies foreign keys in the owning service",
      () => {
        const parent = moduleSpec("district"),
          child = moduleSpec("clinic");
        const ref = { ...field("districtId", "ref", true), arg: parent.name };
        parent.fields = [field("code", "string", true)];
        child.fields = [ref];
        child.behavior = { storage: "relational" };
        const d = {
          ...blank(),
          name: "health",
          runtime,
          database,
          nodeDatabase: database,
          modules: [child, parent],
        };
        if (runtime === "node") assert.throws(() => plan(d), /relational target/i);
        parent.behavior = { storage: "relational" };
        const modules = plan(d).modules;
        assert.deepEqual(
          modules.map((m) => m.behavior.storage),
          ["relational", "relational"],
        );
        assert.equal(
          referenceDetails(d, ref).enforcement,
          (runtime === "go" ? "Go" : "Node.js") +
            " validation and " +
            (database === "sqlite" ? "SQLite" : "PostgreSQL") +
            " foreign key",
        );
        ref.options = { onDelete: "allow" };
        assert.doesNotMatch(referenceDetails(d, ref).enforcement, /foreign key/);
        if (runtime === "node") {
          const spec = { name: parent.name, fields: { code: { type: "string", required: true } } };
          applyBehavior(spec, JSON.stringify(parent.behavior), database);
          assert.equal(spec.storage, "relational");
          assert.throws(() => plan({ ...d, nodeDatabase: "mysql" }), /PostgreSQL or SQLite/);
        }
      },
    );
  }

test("native designer refuses incompatible layouts before generation", () => {
  for (const runtime of ["go", "node"]) {
    const mod = moduleSpec("entry");
    const d = {
      ...blank(),
      name: "ledger",
      runtime,
      database: "sqlite",
      nodeDatabase: "sqlite",
      modules: [mod],
    };
    mod.behavior = { storage: "relational" };
    mod.fields = [field("Code", "string"), field("code", "string")];
    assert.throws(() => plan(d), /distinct|duplicate|column|field/i);
    mod.fields = [field("code", "string")];
    mod.behavior.indexes = [{ fields: { code: 1 }, options: { sparse: true } }];
    assert.throws(() => plan(d), /index|native|relational/i);
  }
});
