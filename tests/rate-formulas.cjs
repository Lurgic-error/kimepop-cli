const test = require("node:test");
const assert = require("node:assert/strict");
const { raw, policy, row } = require("./fixtures/rate-formulas.cjs");
const { normalizeSpec } = require("../utils/spec");
const { calculate } = require("../templates/core/utils/formulas");
const { formulaGraph, formulaPatch } = require("../commands/fieldFormulas");
const { sample } = require("./fixtures/workflow-service.cjs");
const { applyTerms } = require("./fixtures/rate-formulas.cjs");
const input = { ...row, createdAt:"2023-01-01T00:00:00.000Z" };
function run(spec, change = {}) {
  const props = structuredClone({...input,...change});
  calculate(props,normalizeSpec(spec).calculations,Error);
  return props;
}

test("rate policy is typed, bounded, retained on compilation and available to both visual designers", async () => {
  const { plan } = await import("../gui/web/design.mjs");
  const spec = raw();
  const normalized = normalizeSpec(spec);
  assert.deepEqual(normalized.calculations.find(c => c.op === "tierCharge").rate,policy().rate);
  for (const runtime of ["go","node"]) {
    const design = await sample(runtime);
    applyTerms(design.modules[0]);
    assert.doesNotThrow(()=>plan(design),runtime);
    const fee = design.modules[0].behavior.computed.fee;
    fee.rate.bands[1].from="0.00";
    assert.throws(()=>plan(design));
    fee.rate.bands[1].from="20";
    fee.args[2]="currency";
    assert.throws(()=>plan(design));
  }
  for (const change of [
    f=>f.workers={type:"number"}, f=>f.quantity.array=true, f=>f.workers.internal=true,
    f=>f.currency={type:"string",classification:"restricted",writePermission:"claim:private"},
    f=>f.measure={type:"string",inputOnly:true}, f=>f.cost.computed={op:"add",args:["quantity","workers"],version:1},
    f=>f.fee.computed.args[3]="cost",f=>f.fee.computed.args[2]="currency",
    f=>f.fee.computed.rate.tolerance="-1",f=>delete f.fee.computed.rate.tolerance,
    f=>f.fee.computed.rate.unit="custom",f=>f.fee.computed.rate.currency="unknown",
    f=>f.fee.computed.rate.effective="2025-02-29",f=>f.fee.computed.rate.effective="0000-01-01",
    f=>f.fee.computed.rate.effective="2025-01-01T00:00:00Z",f=>f.fee.computed.rate.bands=[],
    f=>f.fee.computed.rate.bands=Array.from({length:25},(_,i)=>({from:String(i),bps:i})),
    f=>f.fee.computed.rate.bands[0].from="1",f=>f.fee.computed.rate.bands[1].from="0.00",
    f=>f.fee.computed.rate.bands[1].from="1e1",f=>f.fee.computed.rate.bands[1].from="0.123456789",
    f=>f.fee.computed.rate.bands[1].bps=10001,f=>f.fee.computed.rate.bands[1].bps=-1,
    f=>f.fee.computed.rate.bands[1].bps=0.5, f=>f.fee.computed.rate.bands[1].extra=true,
    f=>f.fee.computed.rate.extra=true, f=>f.portion.computed.rate=policy().rate,
  ]) {
    const invalid=raw();
    change(invalid.fields);
    assert.throws(()=>normalizeSpec(invalid));
  }
});

test("exact charges apply the full band, one rounding step, UTC inception and inclusive tolerance", () => {
  const spec=raw();
  for(const [cost,declared,expected] of [["10.10","0.49","0.50"],["10.10","0.51","0.50"],
    ["19.99","1.00","1.00"],["20.00","1.50","1.50"],["0.00","0.00","0.00"],
    ["9007199254740993.00","675539944105574.48","675539944105574.48"]])
    assert.equal(run(spec,{cost,declared}).fee,expected);
  assert.equal(run(raw({rounding:"halfUp"})).fee,"0.51");
  assert.equal(run(raw({rounding:"truncate"}),{cost:"10.12"}).fee,"0.50");
  assert.throws(()=>run(raw({rounding:"exact"})));
  assert.equal(run(raw({reconcile:false}),{declared:undefined}).fee,"0.50");
  assert.equal(run(spec,{createdAt:new Date(input.createdAt)}).fee,"0.50");
  assert.equal(run(spec,{createdAt:"2022-12-31T23:00:00-01:00"}).fee,"0.50");
  for (const values of [{cost:"-0.01"},{declared:"0.48"},{declared:"0.52"},{declared:"-0.01"},{declared:undefined},
    {currency:"EUR"},{measure:"hour"},{createdAt:undefined},{createdAt:"2023-02-30T00:00:00Z"},
    {createdAt:"2023-01-01T01:00:00+02:00"},{createdAt:"2022-12-31T23:59:59.999Z"}])
    assert.throws(()=>run(spec,values));
  assert.equal(run(spec).portion,"1666.67");
  assert.equal(run(spec,{quantity:0}).portion,"0.00");
  assert.equal(run(spec,{quantity:6}).portion,"10000.00");
  for (const patch of [{quantity:7},{quantity:-1},{quantity:1.1},{workers:0},{workers:-1},{quantity:false},{workers:"6"},
    {workers:Number.MAX_SAFE_INTEGER+1},{workers:Number.MAX_SAFE_INTEGER+1,quantity:Number.MAX_SAFE_INTEGER+1}])
    assert.throws(()=>run(spec,patch));
});

test("existing prices keep original terms through edits and reviewed rechecks, while mismatched provenance fails closed", () => {
  const first = run(raw());
  const newer = raw({version:2,rounding:"halfUp"});
  newer.fields.fee.computed.rate.bands[0].bps=1000;
  newer.fields.fee.computed.rate.effective="2024-01-01";
  assert.equal(run(newer,{declared:"1.01",createdAt:"2024-03-01T09:00:00Z"}).fee,"1.01");
  const revised = run(newer,{...first,cost:"12.00",declared:"0.60"});
  assert.equal(revised.fee,"0.60");
  assert.deepEqual(revised.metadata.calculations.fee.ratePolicy,policy());
  assert.equal(revised.metadata.formulaVersions.fee,1);
  const graph = formulaGraph(normalizeSpec(newer),newer);
  assert.deepEqual(formulaPatch(graph,revised,"test").rows,[]);
  const old = {...revised,fee:"0.01",metadata:{...revised.metadata,other:"preserved"}};
  const review = formulaPatch(graph,old,"test");
  assert.equal(review.patch.fee,"0.60");
  assert.equal(review.patch.metadata.other,"preserved");
  assert.equal(review.patch.metadata.formulaVersions.fee,1);
  assert.equal(review.rows[0].reason,"Formula v1");
  for (const change of [p=>p.version=3,p=>p.op="divide",p=>p.args[0]="declared",
    p=>p.rounding="unknown",p=>p.rate.bands[0].bps=20000,p=>p.rate.effective="2024-04-01"]) {
    const broken = structuredClone(first);
    change(broken.metadata.calculations.fee.ratePolicy);
    assert.throws(()=>run(newer,broken));
    assert.throws(()=>formulaPatch(graph,broken,"test"));
  }
  const missing=structuredClone(first);
  assert.throws(()=>run(raw(),{...first,metadata:{}}),"a pre-existing charge cannot silently adopt a new schedule");
  assert.throws(()=>formulaPatch(graph,{...first,metadata:{}},"test"));
  delete missing.metadata.calculations.fee.ratePolicy;
  assert.throws(()=>run(newer,missing));
  missing.metadata.calculations.fee.op="divide";
  assert.throws(()=>run(raw(),missing),"do not reinterpret prior values as newly priced records");
  for (const change of [
    rec=>delete rec.metadata.calculations.fee.pricedAt,
    rec=>rec.metadata.calculations.fee.pricedAt="2023-01-01T00:00:01.000Z",
    rec=>rec.metadata.calculations.fee.scale=3,
    rec=>rec.metadata.calculations.fee.legacyUnknown=true,
    rec=>rec.metadata.formulaVersions.fee=2,
    rec=>rec.metadata.calculations.fee.ratePolicy.tier="custom"
  ]) {
    const damaged=structuredClone(first);
    change(damaged);
    assert.throws(()=>run(newer,damaged));
    assert.throws(()=>formulaPatch(graph,damaged,"test"));
  }
});
