const {test}=require("node:test");
const assert=require("node:assert/strict");

test("a passing parent is insufficient when a captured declaration did not pass in Go",()=>{
  const {verify}=require("./check-go-bindings.cjs");
  const cases=[{source:"tests/example.test.js:1:1",name:"sample",declarations:[1]}];
  const rows=[{origin:"example:5"}];
  const parent="--- PASS: TestNodeDeclarations (0s)\n";
  const child="    --- PASS: TestNodeDeclarations/001_example:5 (0s)\n";
  assert.throws(()=>verify(rows,cases,parent));
  assert.throws(()=>verify(rows,cases,parent+child.replace(":5",":8")));
  assert.throws(()=>verify(rows,[{...cases[0],declarations:[2]}],child));
  assert.throws(()=>verify(rows,[],child));
  assert.deepEqual(verify(rows,cases,parent+child),[["tests/example.test.js:1","sample","TestNodeDeclarations/001_example:5"]]);
});

test("a declaration used by a different test cannot satisfy a mapped case", () => {
  const {verify}=require("./check-go-bindings.cjs");
  const rows=[{origin:"example:5"}];
  const child="    --- PASS: TestNodeDeclarations/001_example:5 (0s)\n";
  const ledger="source\tgoTest\tplatformReason\tcase\ntests/example.test.js:1\tTestNodeDeclarations\t\tsample\n";
  const inputs=[{source:"tests/example.test.js:1:1",name:"another case",declarations:[1]}];
  assert.throws(()=>verify(rows,inputs,child,ledger),/no captured declaration/);
  inputs.push({...inputs[0],name:"sample"});
  assert.equal(verify(rows,inputs,child,ledger).length,2);
});
