const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
test("scale fixtures form independent owners and never replace an existing destination", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"kp-fixtures-"));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const target = path.join(dir,"designs");
  const run = () => spawnSync(process.execPath,[path.resolve("scripts/benchmark-generation.cjs"),target],{cwd:dir});
  assert.equal(run().status,0);
  const { plan, servicePlans } = await import("../gui/web/design.mjs");
  for (const [size, count, owners] of [["small",10,1],["medium",100,10],["large",300,37],["enterprise",1000,100]]) {
    for (const runtime of ["go","node"]) {
      const d = JSON.parse(fs.readFileSync(path.join(target,size+"-"+runtime+".json")));
      assert.equal(d.modules.length,count);
      assert.equal(d.runtime,runtime);
      const services = servicePlans(plan(d));
      assert.equal(services.length,owners);
      assert.equal(d.modules.reduce((n,m) => n+m.fields.length,0),count * 100);
      const refs = d.modules.flatMap((m) => m.fields.filter((f) => f.type === "ref"));
      if (size === "enterprise") assert.equal(refs.length,5000);
      for (const mod of d.modules) for (const f of mod.fields.filter((v) => v.type === "ref"))
        assert.equal(d.modules.find((other) => other.name === f.arg).service,mod.service);
    }
  }
  const first = path.join(target,"small-go.json");
  fs.writeFileSync(first,"owner-managed");
  assert.notEqual(run().status,0);
  assert.equal(fs.readFileSync(first,"utf8"),"owner-managed");
});
