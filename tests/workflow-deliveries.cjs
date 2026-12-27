const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { generate } = require("./fixtures/workflow-service.cjs");
const sample = require("./fixtures/service-links.json");

const transition = ["open", "released"];
function source(module) {
  module.statuses = ["open", "held", "released"];
  module.behavior = { transitions: { open: ["held", "released"], held: ["released"], released: [] } };
}
function binding() {
  return { ...sample.integrations[0], source: "review", sourceModule: "claim", trigger: "changeStatus",
    transition: [...transition], mappings: [{from:"evidence", to:"reference", required:true, type:"string", transform:"copy"}] };
}

for (const runtime of ["go", "node"]) test(runtime + " source review preserves the exact transition required by a delivery", {
  skip: runtime==="go" && !process.env.KIMEPOP_GUI_TEST_GO,
}, async t => {
  const { root, workspace } = await generate(t, runtime, source);
  t.after(() => workspace.console.close());
  fs.mkdirSync(path.join(root, "integrations"), {recursive:true});
  const file = path.join(root, "integrations/contracts.json");
  const original = JSON.stringify({version:1, service:"review", integrations:[binding()]});
  fs.writeFileSync(file, original);
  const {revision, design} = workspace.read();
  const changed = structuredClone(design);
  changed.modules[0].behavior.transitions.open = ["held"];
  await assert.rejects(workspace.review(revision, changed), /delivery.*open → released/i);
  assert.equal(workspace.read().revision,revision);
  assert.equal(fs.readFileSync(file,"utf8"),original);
  // Unrelated transitions remain editable.
  const other = structuredClone(design);
  other.modules[0].behavior.transitions.held = ["open","released"];
  assert.ok((await workspace.review(revision,other)).files.length);
  assert.equal(workspace.read().revision,revision);
  fs.writeFileSync(file,JSON.stringify({version:1,service:"unrelated",integrations:[binding()]}));
  const wrongOwner = workspace.read();
  await assert.rejects(workspace.review(wrongOwner.revision,other),/installed delivery contracts/);
  assert.equal(workspace.read().revision,wrongOwner.revision);
  fs.writeFileSync(file,"{");
  const unreadable = workspace.read();
  await assert.rejects(workspace.review(unreadable.revision,other),/installed delivery contracts/);
  assert.equal(workspace.read().revision,unreadable.revision);
});

test("an in-progress workflow cannot remove the trigger of a scoped delivery", async () => {
  const { checkModuleGroup, blank, moduleSpec, field } = await import("../gui/web/design.mjs");
  const { architectureFor } = await import("../gui/web/project-model.mjs");
  const claim = {...moduleSpec("claim"), fields:[field("evidence","string",true)]};
  source(claim);
  const design = { ...blank(), name:"review", modules:[
    claim, {...moduleSpec("invoice"),service:"invoicing",fields:[field("reference","string",true)]},
  ] };
  const link = binding();
  design.architecture = {...architectureFor(design), integrations:[link]};
  const check = () => checkModuleGroup(design,[claim]);
  assert.doesNotThrow(check);
  claim.behavior.transitions.open = ["held"];
  assert.throws(check,/delivery.*open → released/i);
  delete link.transition;
  assert.doesNotThrow(check);
  claim.behavior.actions = ["find"];
  assert.throws(check,/Delivery .*needs status changes/);
  delete claim.behavior.actions;
  link.transition = transition;
  link.source = "invoicing";
  assert.doesNotThrow(check);
});
