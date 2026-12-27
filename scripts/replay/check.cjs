// Verify that the replay executed exactly the original assertion sites,
// including loop counts, for every case in this suite.
const fs=require("node:fs");
const assert=require("node:assert/strict");
const [suite,dir]=process.argv.slice(2);
const file="tests/"+suite+".test.js";
const rows=fs.readFileSync("docs/GO-ASSERTIONS.tsv","utf8").trimEnd().split("\n").filter(row=>row.startsWith(file+":"));
const results=fs.readdirSync(dir).flatMap(p=>JSON.parse(fs.readFileSync(dir+"/"+p,"utf8")));
assert.ok(rows.length);
assert.equal(results.length,rows.length);
let total=0;
for(const row of rows) {
 const [source,name,,,,expected]=row.split("\t");
 const item=results.find(t=>t.source.replace(/:\d+$/,"")===source&&t.name===name);
 assert.ok(item,name);
 const sites=Object.entries(item.assertions).map(([site,n])=>{
  total+=n;
  return site.slice(file.length+1)+" x"+n;
 }).sort();
 assert.equal(sites.join(", ")||"-",expected,name);
}
console.log(rows.length,"cases,",total,"original assertion calls (includes fixture and JS-only checks)");
const {checkCalls}=require("./bindings.cjs");
const compared=checkCalls(require("./calls.json")[suite],results);
console.log(compared,"cases called Go within the test body");
