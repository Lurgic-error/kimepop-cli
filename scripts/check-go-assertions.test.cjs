const {test} = require("node:test");
const assert = require("node:assert/strict");
const {inventory} = require("./check-go-assertions.cjs");

test("trace joins by registration and name, counts loops and rejects drift", () => {
  const cases = "source\tgoTest\tplatformReason\tcase\ntests/a.test.js:4\tTestA\t\tfirst\ntests/a.test.js:4\t\tJS only\tsecond\n";
  const first = {source:"tests/a.test.js:4:1",name:"first",assertions:{"tests/a.test.js:5:3 equal":4}};
  const second = {...first,name:"second",assertions:{"tests/a.test.js:9:6 throws":1}};
  const run = (rows,js="expected",go="assertion") => inventory(cases,rows,()=>js,new Map([["TestA",go]]));
  const baseline=run([first,second]);
  assert.equal(run([second,first]),baseline);
  assert.match(baseline,/5:3 equal x4/);
  assert.match(baseline,/9:6 throws x1/);
  assert.throws(()=>run([first,first,second]));
  assert.throws(()=>run([first]));
  assert.throws(()=>run([first,second,{...second,name:"unexpected"}]));
  assert.throws(()=>run([first,second],"expected",""));
  for (const assertions of [{},{"tests/a.test.js:5:3 equal":3},{"tests/a.test.js:5:3 match":4}]){
    assert.notEqual(run([{...first,assertions},second]),baseline);
  }
  assert.notEqual(run([first,second],"changed"),baseline);
  assert.notEqual(run([first,second],"expected","weakened"),baseline);
});

test("live HTTP rows detect a changed comparator even when the entry point is unchanged",()=>{
 const {bindHTTP}=require("./check-go-assertions.cjs");
 const target=new Map([["TestLiveNodeHTTP","entry point"]]);
 const expected=bindHTTP(target,()=>"same").get("TestLiveNodeHTTP");
 const actual=bindHTTP(target,file=>file.endsWith("/testdata/live_test.go")?"weaker":"same").get("TestLiveNodeHTTP");
 assert.notEqual(actual,expected);
 assert.equal(target.get("TestLiveNodeHTTP"),"entry point");
});

test("all Go comparators in a combined contract are bound to their source",()=>{
  const ledger = "source\tgoTest\tplatformReason\tcase\ntests/a.test.js:1\tTestRead,TestWrite\t\taccess\n";
  const trace=[{source:"tests/a.test.js:1:1",name:"access",assertions:{"tests/a.test.js:2:1 ok":1}}];
  const run=(read,write)=>inventory(ledger,trace,()=>"fixture",new Map([["TestRead",read],["TestWrite",write]]));
  const result=run("read","write");
  assert.notEqual(result,run("read","changed"));
  assert.notEqual(result,run("changed","write"));
  assert.throws(()=>run("read"),/missing binding/);
});
