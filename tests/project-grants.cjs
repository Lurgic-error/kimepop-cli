const test = require("node:test");
const assert = require("node:assert/strict");
const {normalizeSpec, newModuleNaming, ACTION_TO_PERMISSION} = require("../utils/spec");
const {validatePlannedLinks} = require("../gui/architecture");

async function example(runtime, name, behavior) {
  const model = await import("../gui/web/project-model.mjs");
  const editor = await import("../gui/web/project-links.mjs");
  const {projectReport} = await import("../gui/web/project-report.mjs");
  const {plan, readDesign, moduleNaming} = await import("../gui/web/design.mjs");
  const resource = (key, service) => ({
    name:key, service, domain:"", statuses:[],
    fields:[{name:"label",type:"string",arg:"",required:true,array:false}],
  });
  const target = resource(name,"accounting");
  if (behavior) target.behavior = behavior;
  const design = {name:"sales",version:1,runtime,database:"sqlite",nodeDatabase:"sqlite",enterprise:false,
    modules:[resource("order",""), target]};
  const a = design.architecture = model.architectureFor(design);
  const ctx = {a, services:model.ownersOf(design), modules:design.modules};
  a.requirements = [{id:"READ-1",service:"accounting",module:name,workflow:"",rule:"",operation:"list",
    test:"",owner:"Billing",criteria:"Review invoice details."}];
  const grant = normalizeSpec({name, fields:{label:"string!"}, ...newModuleNaming(name,{}), ...behavior});
  const link = {...editor.connection(ctx,"sales","accounting"),enabled:true,
    mappings:[{from:"label",to:"label",required:true,transform:"copy",type:"string"}]};
  const validate = item => model.validateArchitecture({...a,integrations:[item]},ctx.services,ctx.modules,moduleNaming);
  return {design,ctx,grant,link,editor,projectReport,validate,plan,readDesign};
}

for (const runtime of ["node","go"]) {
  test(runtime+" generated receiver and both integration contracts agree on the grant", {
    skip:runtime==="go"&&!process.env.KIMEPOP_GO?"Set KIMEPOP_GO for generated Go source.":false,
  },async()=>{
    const generate = require("../gui/generate");
    const {unzipSync} = require("fflate");
    const {ctx,design,link,editor,plan} = await example(runtime,"invoices");
    design.architecture = editor.checkedProject(ctx,link);
    const compiled = plan(design);
    const bad = structuredClone(compiled);
    bad.architecture.integrations[0].permission = "invoices:create";
    await assert.rejects(()=>generate(bad,AbortSignal.timeout(30000)),/permission/);
    const zip = unzipSync(await generate(compiled,AbortSignal.timeout(30000)));
    const file = key=>Buffer.from(zip["sales/services/"+key]).toString("utf8");
    for (const owner of ["sales","accounting"]) {
      const contracts = JSON.parse(file(owner+"/integrations/contracts.json"));
      assert.deepEqual(contracts.integrations,[link]);
    }
    const generated = runtime==="go"?"internal/modules/invoices/module_gen.go":"src/modules/invoices/_generated/permissions.js";
    const receiver = file("accounting/"+generated);
    assert.match(receiver,/"invoice:create"/);
    assert.doesNotMatch(receiver,/"invoices:create"/);
  });

  test(runtime+" report defaults follow the runtime entity name, including irregular and compound plurals",async()=>{
    for(const name of ["orders","categories","serviceTickets","people","equipment","invoice"]) {
      const {ctx,grant,projectReport,readDesign,design} = await example(runtime,name);
      readDesign(JSON.stringify(design));
      const report = projectReport(ctx);
      const table = report.sections.find(s=>s.title==="Operation permissions");
      const rows = table.body.filter(row=>row[0]==="accounting / "+name);
      assert.equal(rows.length,grant.actions.length);
      for(const [,op,permission] of rows) {
        assert.equal(permission,grant.permissions[ACTION_TO_PERMISSION[op]],name+" "+op);
      }
    }
  });

  test(runtime+" service links, saved plans and the generation host agree on the create permission",async()=>{
    for(const name of ["invoices","categories","people","serviceTickets"]) {
      const {ctx,design,link,grant,editor,validate,readDesign,plan} = await example(runtime,name);
      assert.equal(link.permission,grant.permissions.create);
      validate(link);
      design.architecture = editor.checkedProject(ctx,link);
      const saved = readDesign(JSON.stringify(design));
      const compiled = plan(saved);
      validatePlannedLinks(ctx.services,compiled);
      const old = {...link,permission:name+":create"};
      assert.throws(()=>validate(old),/permission/);
      assert.throws(()=>editor.checkedProject(ctx,old),/permission/);
      compiled.architecture.integrations[0].permission = old.permission;
      assert.throws(()=>validatePlannedLinks(ctx.services,compiled),/permissions/);
    }
  });

  test(runtime+" configured permissions override defaults even when they match the unnormalized module name",async()=>{
    for(const create of ["billing:create","invoices:create"]) {
      const behavior = {permissions:{read:"ledger:view",create}};
      const {ctx,design,link,editor,projectReport,validate,readDesign,plan} = await example(runtime,"invoices",behavior);
      assert.equal(link.permission,create);
      validate(link);
      assert.throws(()=>validate({...link,permission:"invoice:create"}),/permission/);
      design.architecture = editor.checkedProject(ctx,link);
      validatePlannedLinks(ctx.services,plan(readDesign(JSON.stringify(design))));
      const perms = projectReport(ctx).sections.find(s=>s.title==="Operation permissions").body;
      const actual = op => perms.find(row=>row[0]==="accounting / invoices"&&row[1]===op)[2];
      assert.equal(actual("create"), create);
      assert.equal(actual("list"), "ledger:view");
      assert.equal(actual("find"), "ledger:view");
      assert.equal(actual("archive"), "invoice:archive");
    }
  });

  test(runtime+" source projections include effective grants for custom singular names without rewriting the authored spec",async()=>{
    const {describeBehavior,patchBehavior} = require("../gui/domain-project");
    const {publicBehavior} = require("../gui/workspace-architecture");
    const {ctx,design,link,editor,projectReport,validate} = await example(runtime,"invoices");
    const target = design.modules[1];
    const spec = {name:"invoices",singular:runtime==="go"?"customer-note":"customer_note",plural:"invoices",
      permissions:{read:"billing:view"},fields:{label:{type:"string",required:true}}};
    const before = structuredClone(spec);
    describeBehavior(spec,target,design);
    assert.equal(target.singular,undefined);
    assert.equal(target.plural,undefined);
    assert.equal(editor.destination(target).permission,"customerNote:create");
    assert.equal(publicBehavior(target.behavior).behavior.permissions.create,"customerNote:create");
    const rows = projectReport(ctx).sections.find(s=>s.title==="Operation permissions").body;
    assert.equal(rows.find(r=>r[0]==="accounting / invoices"&&r[1]==="list")[2],"billing:view");
    validate({...link,permission:"customerNote:create"});
    assert.throws(()=>validate({...link,permission:"invoice:create"}),/permission/);
    assert.equal(patchBehavior({mod:target,spec},structuredClone(target),spec.fields),false);
    assert.deepEqual(spec,before);
    const changed = structuredClone(target);
    changed.behavior.permissions.archive="billing:archive";
    assert.equal(patchBehavior({mod:target,spec},changed,spec.fields),true);
    assert.deepEqual(spec,{...before,permissions:{read:"billing:view",archive:"billing:archive"}});
  });

  test(runtime+" nested resources report the child entity and honor its explicit permission",async()=>{
    const {ctx,design,projectReport} = await example(runtime,"invoices");
    const {architectureFor,ownersOf} = await import("../gui/web/project-model.mjs");
    const child = {...structuredClone(design.modules[1]),name:"invoices/lineItems",behavior:{permissions:{read:"billing:item:view"}}};
    design.modules.push(child);
    const report = projectReport({...ctx,a:architectureFor(design),services:ownersOf(design)});
    const rows = report.sections.find(s=>s.title==="Operation permissions").body;
    const matching = op=>rows.find(r=>r[0]==="accounting / invoices/lineItems"&&r[1]===op)[2];
    assert.equal(matching("list"),"billing:item:view");
    assert.equal(matching("create"),"lineItem:create");
  });

  test(runtime+" legacy permissions remain unchanged on read and need a reviewed, versioned correction before generation",async()=>{
    const {ctx,design,link,editor,plan,readDesign} = await example(runtime,"invoices");
    const old = {...link,permission:"invoices:create"};
    const other = {...old,id:"second-invoice"};
    design.architecture.integrations = [old,other];
    const saved = JSON.stringify(design);
    assert.deepEqual(readDesign(saved).architecture.integrations,[old,other]);
    assert.throws(()=>plan(readDesign(saved)),/permission/);
    assert.throws(()=>editor.checkedProject(ctx,{...old,permission:"invoice:create"},old.id),/version/);
    const corrected = {...old,permission:"invoice:create",version:2};
    const next = editor.checkedProject(ctx,corrected,old.id);
    assert.deepEqual(next.integrations,[corrected,other]);
    assert.equal(JSON.stringify(design),saved);
    const partial = readDesign(JSON.stringify({...design,architecture:next}));
    assert.throws(()=>plan(partial),/permission/);
    const {validateArchitecture} = await import("../gui/web/project-model.mjs");
    const changed = structuredClone(next);
    changed.integrations[1].version++;
    assert.throws(()=>validateArchitecture(changed,ctx.services,design.modules,undefined,next),/permission/);
    const unrelated = structuredClone(next);
    unrelated.project.id = crypto.randomUUID();
    assert.throws(()=>validateArchitecture(unrelated,ctx.services,design.modules,undefined,next),/permission/);
    const last = {...other,permission:"invoice:create",version:2};
    partial.architecture = editor.checkedProject({...ctx,a:next},last,other.id);
    assert.deepEqual(plan(partial).architecture.integrations,[corrected,last]);

    for (const change of [
      input=>input.architecture.integrations[0].permission="billing:create",
      input=>input.architecture.integrations[0].path="/api/v1/foreign",
      input=>input.architecture.integrations[0].targetModule="unknown",
      input=>input.modules[1].behavior={permissions:{create:"billing:create"}},
    ]) {
      const bad = JSON.parse(saved);
      change(bad);
      assert.throws(()=>readDesign(JSON.stringify(bad)));
    }
  });
}
