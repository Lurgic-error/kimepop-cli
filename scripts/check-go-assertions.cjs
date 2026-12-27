const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {createHash} = require("node:crypto");

const read = file => fs.readFileSync(file,"utf8");
const digest = content => createHash("sha256").update(content).digest("hex").slice(0,24);

// Locations alone cannot catch an edited predicate or expected value.
// Bind each trace to the reference file (including shared helpers) and
// the named Go test. Helper and generated code still need semantic review.
function inventory(cases, traces, source, targets) {
  const rows=["source\tcase\tgoTest\treferenceHash\tgoHash\tassertions"];
  const remaining = new Map();
  for (const item of traces) {
    const key = item.source.replace(/:\d+$/,"")+"\t"+item.name;
    assert(!remaining.has(key),"duplicate trace "+key);
    remaining.set(key,item.assertions);
  }
  const hashes = new Map();
  for (const line of cases.trimEnd().split("\n").slice(1)) {
    const [location,target,reason,name] = line.split("\t");
    const key=location+"\t"+name;
    const sites=remaining.get(key);
    assert(sites,"missing trace "+key);
    remaining.delete(key);
    const file=location.replace(/:\d+$/,"");
    if(!hashes.has(file)) hashes.set(file,digest(source(file)));
    const calls=Object.entries(sites).map(([site,count])=>{
      assert(site.startsWith(file+":") && Number.isSafeInteger(count) && count>0,site);
      return site.slice(file.length+1)+" x"+count;
    }).sort();
    const definitions=target ? target.split(",").map(name=>targets.get(name)) : [];
    assert(target ? definitions.every(Boolean) : reason,"missing binding "+key);
    const go=definitions.length>1 ? JSON.stringify(definitions) : definitions[0];
    rows.push([location,name,target||"-",hashes.get(file),go?digest(go):"-",calls.join(", ")||"-"].join("\t"));
  }
  assert.equal(remaining.size,0,"unexpected reference cases "+[...remaining.keys()].join(", "));
  return rows.join("\n")+"\n";
}

function goTests() {
  const tests=new Map();
  for(const file of fs.globSync(["internal/**/*_test.go","cmd/**/*_test.go","gui/*_test.go"])) {
    if (file.split(path.sep).includes("testdata")) continue;
    // Go sources here are gofmt'd. Function bodies end at column one.
    for (const [body,name] of read(file).matchAll(/^func (Test\w+)\(t \*testing\.T\) \{[\s\S]*?^\}/gm)) {
      assert(!tests.has(name),"ambiguous Go target "+name);
      tests.set(name,file+"\n"+body);
    }
  }
  return tests;
}
// The HTTP test delegates to a shared runner and generates the actual
// assertions into a separate module. Bind those files as part of the test.
function bindHTTP(targets, source) {
  const result=new Map(targets);
  const name="TestLiveNodeHTTP";
  assert(result.has(name),"missing live HTTP target");
  const files=["live_test.go","testdata/live_test.go","testdata/requests.cjs",
    "testdata/db_test.go","testdata/live_default_test.go","testdata/documentdb_test.go"];
  result.set(name,[targets.get(name),...files.map(file=>source("internal/scaffold/"+file))].join("\n"));
  return result;
}
module.exports={inventory,bindHTTP};
if(require.main===module) {
  const directory=process.argv[2];
  const traces=fs.readdirSync(directory).filter(f=>f.endsWith(".json"))
    .flatMap(f=>JSON.parse(read(path.join(directory,f))));
  const observed=inventory(read("docs/GO-CASES.tsv"),traces,read,bindHTTP(goTests(),read));
  if(process.argv[3]==="--print") process.stdout.write(observed);
  else {
    const rows=observed.split("\n");
    const expected=read("docs/GO-ASSERTIONS.tsv").split("\n");
    assert.equal(rows.length,expected.length,"assertion inventory length changed");
    for(let i=0;i<rows.length;i++) {
      assert.equal(rows[i],expected[i],"review assertion drift on line "+(i+1));
    }
    const sites=traces.flatMap(t=>Object.keys(t.assertions));
    const calls=traces.flatMap(t=>Object.values(t.assertions)).reduce((x,y)=>x+y,0);
    console.log("Reference assertions",{cases:traces.length,sites:new Set(sites).size,calls});
  }
}
