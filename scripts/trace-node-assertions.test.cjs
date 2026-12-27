const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test("assertion audit includes named test imports and direct checks without recording values", t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-audit-"));
  t.after(() => fs.rmSync(cwd, {recursive:true, force:true}));
  fs.mkdirSync(path.join(cwd, "tests"));
  fs.writeFileSync(path.join(cwd, "tests/example.test.js"), [
    'const { test } = require("node:test");',
    'const assert = require("node:assert/strict");',
    'test("named",()=>{assert(1,"sensitive details");assert.equal(2,2)});',
    'require("node:test")("default",()=>assert.ok(true));',
  ].join("\n"));
  execFileSync(process.execPath, ["--require", require.resolve("./trace-node-assertions.cjs"), "tests/example.test.js"],
    {cwd,env:{...process.env, KIMEPOP_ASSERTIONS:cwd}});
  const data=fs.readdirSync(cwd).filter(f=>f.endsWith(".json")).flatMap(f=>JSON.parse(fs.readFileSync(path.join(cwd,f))));
  assert.deepEqual(data.map(x=>x.name),["named","default"]);
  assert.deepEqual(data.map(x=>Object.keys(x.assertions).map(k=>k.split(" ").at(-1))),[["assert","equal"],["ok"]]);
  assert.ok(!JSON.stringify(data).includes("sensitive details"));
});
