const test=require("node:test");
const assert=require("node:assert/strict");
test("dependency paths respect service ownership, child paths, cycles and disabled contracts",async()=>{
 const {moduleImpact}=await import("../gui/web/design.mjs");
 const root={name:"order",fields:[]},line={name:"order/line",fields:[]};
 const order={name:"order",service:"audit",fields:[]};
 const log={name:"log",service:"audit",fields:[{name:"independent",type:"ref",arg:"order"}]};
 const item={name:"item",fields:[{name:"group",type:"object",properties:[{name:"line",type:"polymorphicRef",arg:"order/line,item"}]}]};
 const payment={name:"payment",fields:[{name:"source",type:"ref",arg:"order"},{name:"alias",type:"ref",arg:"order"}]};
 root.fields.push({name:"payment",type:"ref",arg:"payment"});
 const d={name:"store",modules:[root,order,log,line,item,payment],architecture:{
   resources:[{name:"order",id:"order1",service:"store"}],relations:[{resource:"order1",contract:"Order status"}],
   integrations:[{id:"notify",enabled:false,source:"store",sourceModule:"order",target:"audit",targetModule:"log"}]}};
 const result=moduleImpact(d,root);
 assert.deepEqual(result.direct.map(e=>e.label),["order/line","payment.source","payment.alias"]);
 assert.deepEqual(result.indirect.map(e=>e.label),["item.group.line"]);
 assert.deepEqual(result.contracts.sort(),["Order status","notify"]);
 assert.deepEqual(moduleImpact(d,order).direct.map(e=>e.label),["log.independent"]);
 assert.deepEqual(moduleImpact(d,order).contracts,[]);
});
