const {test}=require("node:test");
const assert=require("node:assert/strict");
const {checkCalls}=require("./replay/bindings.cjs");

test("a replay cannot replace a Go call with fixture code or move it to another case",()=>{
 const expected={"compiler":{"fields":2,"spec":1},"fixture":{}};
 const cases=[{name:"fixture"},{name:"compiler",calls:{spec:1,fields:2}}];
 assert.equal(checkCalls(expected,cases),1);
 for(const drift of [
  [{name:"fixture"},{name:"compiler",calls:{spec:1,fields:1}}],
  [{name:"compiler"},{name:"fixture",calls:cases[1].calls}],
  [cases[0],cases[0]],
  cases.slice(1),
 ])assert.throws(()=>checkCalls(expected,drift));
});
