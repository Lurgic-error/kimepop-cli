// Require the exact declaration subtest for each observed reference input.
// A binding covers the compared declaration, not downstream JS source checks.
const fs=require("node:fs");
const assert=require("node:assert/strict");

function verify(rows,cases,log,ledger="") {
  const passed=new Set(Array.from(log.matchAll(/^\s*--- PASS: (TestNodeDeclarations\/\S+) /gm),m=>m[1]));
  const targets=rows.map(({origin},i)=>"TestNodeDeclarations/"+String(i+1).padStart(3,"0")+"_"+origin);
  const links=[];
  for(const item of cases) {
    for(const n of new Set(item.declarations)) {
      assert(Number.isInteger(n)&&n>0&&n<=targets.length,"unknown declaration");
      const target=targets[n-1];
      assert(passed.has(target),"missing Go pass for "+target);
      links.push([item.source.replace(/:\d+$/,""),item.name,target]);
    }
  }
  assert.ok(links.length,"no declaration bindings");
  const linkedCases = new Set(links.map(([location,title]) => location+"\t"+title));
  for (const entry of ledger.trimEnd().split(/\r?\n/).slice(1)) {
    const [location,target,,title] = entry.split("\t");
    if (target.split(",").includes("TestNodeDeclarations")) {
      const key=location+"\t"+title;
      assert(linkedCases.has(key),"no captured declaration for "+key);
    }
  }
  // Some declarations are created by top-level suite setup.
  for(const target of targets) assert(passed.has(target),"missing Go pass for "+target);
  return links;
}

module.exports={verify};
if(require.main===module){
 const [folder,log]=process.argv.slice(2);
 const rows=fs.readFileSync("internal/scaffold/testdata/node_contract.jsonl","utf8").trimEnd().split("\n").map(s=>JSON.parse(s));
 const cases=fs.readdirSync(folder).filter(f=>f.endsWith(".json")).flatMap(f=>JSON.parse(fs.readFileSync(folder+"/"+f,"utf8")));
 const ledger=fs.readFileSync("docs/GO-CASES.tsv","utf8");
 const links=verify(rows,cases,fs.readFileSync(log,"utf8"),ledger);
 if(process.argv.includes("--print")){
   console.log("source\tcase\tgoSubtest");
   for(const link of links.sort()) console.log(link.join("\t"));
 }else console.log("Declaration comparison",{fixtures:rows.length,cases:new Set(links.map(([s,t])=>s+"\t"+t)).size,links:links.length});
}
