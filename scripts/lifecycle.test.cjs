// Cross-runtime regression. The original spec suite explicitly requires
// {} to mean unconstrained. Exercise the actual entity as well.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const build=require("../templates/core/builders/buildMakeEntity");
test("empty transition declarations stay open and non-empty ones close omitted states",()=>{
  const actor={userId:"synthetic"};
  const make=transitions=>build({
    entityName:"Widget",statuses:["draft","active"],transitions,
    ID:{createID:()=>"w"},clock:{now:()=>new Date(0)}
  });
  assert.doesNotThrow(()=>make({})().changeStatus("active",actor));
  assert.throws(()=>make({})().changeStatus("unknown",actor),/Invalid Widget status/);
  assert.throws(()=>make({draft:["active"]})({status:"active"}).changeStatus("draft",actor),/Cannot change/);
  assert.throws(()=>make({draft:[]})().changeStatus("active",actor),/Cannot change/);
});
