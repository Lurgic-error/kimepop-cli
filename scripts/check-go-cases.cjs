const fs = require("node:fs");
const assert = require("node:assert/strict");

// Compare names as well as locations. Parameterized Node tests can share a line.
function check(ledger, results, log) {
  const [header,...rows] = ledger.trimEnd().split(/\r?\n/);
  assert.equal(header, "source\tgoTest\tplatformReason\tcase");
  const remaining = new Set(results.map(([source,name])=>source+"\t"+name));
  assert.equal(remaining.size, results.length, "duplicate reference results");
  const passed = new Set(Array.from(log.matchAll(/^--- PASS: (Test\w+) /gm), m => m[1]));
  const targets = new Set();
  let mapped = 0;
  for (const row of rows) {
    const fields = row.split("\t");
    assert.equal(fields.length,4,row);
    const [source,target,reason,name] = fields;
    assert(remaining.delete(source+"\t"+name), "stale or duplicate entry "+row);
    assert(Boolean(target)!==Boolean(reason.trim()),"provide exactly one test or reason "+row);
    if (target) {
      const names=target.split(",");
      assert.equal(new Set(names).size,names.length,"duplicate Go target in "+row);
      for (const name of names) {
        assert(passed.has(name), "missing Go pass for "+name+" in "+row);
        targets.add(name);
      }
      mapped++;
    }
  }
  assert(remaining.size===0, "unmapped Node tests "+[...remaining].join("\n"));
  return {total:rows.length,mapped,platform:rows.length-mapped,targets:targets.size};
}
module.exports = {check};
if (require.main===module) {
  const [node,go] = process.argv.slice(2).map(file=>fs.readFileSync(file,"utf8"));
  const results = node.trimEnd().split("\n").map(line=>JSON.parse(line));
  const counts = check(fs.readFileSync("docs/GO-CASES.tsv","utf8"),results,go);
  console.log("Reference cases", counts);
}
