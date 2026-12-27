// Permission examples are offline checks. These fixtures use disposable service
// source and synthetic values only, even where an optional Go CLI is available.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const go = process.env.KIMEPOP_GO || process.env.KIMEPOP_GUI_TEST_GO;
const node = require.resolve("../bin/cli.js");
const privateFact = "private-synthetic-note";

function execute(cwd, runtime, args, status = 0) {
  const [exe, ...argv] = runtime === "go" ? [go, ...args] : [process.execPath, node, ...args];
  const result = spawnSync(exe, argv, { cwd, encoding: "utf8", timeout: 60000 });
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  assert.ok(!output.includes(privateFact), "Command disclosed a synthetic value");
  assert.equal(result.status, status, args[0] + " failed. " + result.stderr.slice(-200));
  if (status) assert.equal(result.stdout, "");
  return status ? result.stderr : result.stdout;
}

function sourceHash(root) {
  const hash = createHash("sha256");
  for (const rel of fs.readdirSync(root, { recursive: true }).sort()) {
    hash.update(rel);
    const file = path.join(root, rel);
    if (fs.statSync(file).isFile()) hash.update(fs.readFileSync(file));
  }
  return hash.digest("hex");
}

function fixture(t, runtime) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "kp-permission-facts-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  execute(work, runtime, ["new", "workshop", "--db", "sqlite"]);
  const root = path.join(work, "workshop");
  const run = (...args) => execute(root, runtime, args);
  run(
    "m",
    "note",
    "--fields",
    "title:string!",
    "--module-options",
    JSON.stringify({ recordScope: "creator" }),
  );
  run(
    "m",
    "claim",
    "--fields",
    "title:string!",
    "--statuses",
    "draft,submitted",
    "--module-options",
    JSON.stringify({
      recordScope: "assigned",
      ...(runtime === "go" && { auditTrail: true }),
      transitions: { draft: ["submitted"], submitted: [] },
      workflowPolicy: {
        version: 1,
        guards: [{ from: "draft", to: "submitted", permission: "claims:submit" }],
      },
    }),
  );
  return { root, run };
}
const actorArgs = (module, actor, action, grants) => [
  "permissions",
  "explain",
  "--actor",
  actor,
  "--module",
  module,
  "--action",
  action,
  "--grants",
  grants,
];
for (const runtime of ["node", "go"]) test(runtime+" permissions explain checks the declared context, field grants and assignment separately", {
  timeout: 120000, skip:runtime==="go" && !go,
},t=>{
  const {root,run}=fixture(t,runtime);
  const contextPolicy={version:1,tenant:"east",organization:"ops",
    rules:[
      {name:"inspect",subject:"assigned",effect:"allow",role:"clerk",purpose:"inspection",actions:["find"]},
      {name:"barred",subject:"any",effect:"deny",role:"barred",actions:["find"]},
      {name:"verify",subject:"independent",effect:"allow",role:"clerk",actions:["update"]},
    ],fields:{memo:{read:"order:see",write:"order:edit",mask:"redact"}}};
  run("m","order","--fields","name:string!,memo:string","--module-options",JSON.stringify({contextPolicy}));
  const before=sourceHash(root);
  const grants="order:*,tenant:east,organization:ops,role:clerk,purpose:inspection,order:assigned:order12";
  const record={orderId:"order12",createdBy:{userId:"writer"},lastModifiedBy:{userId:"editor"},memo:privateFact};
  const check=(expected, rights=grants,claims={},action="find",row=record)=>{
    const result=run(...actorArgs("order","peer",action,rights),"--record",JSON.stringify(row),
      "--claims",JSON.stringify({principalType:"human",...claims}));
    assert.equal(result.split(" ")[0],expected,action);
    assert.ok(!result.includes("order12"));
  };
  check("allow");
  check("deny",grants+",role:barred");
  check("deny",grants+",tenant:west");
  check("deny",grants,{organizationId:"another"});
  check("deny",grants,{purpose:"edit"});
  check("deny",grants.replace("order12","unrelated"));
  check("deny","*");
  check("allow",grants,{},"update");
  check("deny",grants,{principalType:"service"},"update");
  check("deny",grants,{},"update",{...record,lastModifiedBy:{userId:"peer"}});
  assert.equal(sourceHash(root),before);
});
const facts = (module, owner = "maker", id = "case17") => ({
  [module + "Id"]: id,
  createdBy: { userId: owner },
  comment: privateFact,
});

for (const runtime of ["node", "go"]) {
  test(
    runtime + " repeated explanation inputs fail privately before opening a service",
    { skip: runtime === "go" && !go && "Set KIMEPOP_GO for the paired CLI." },
    (t) => {
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "kp-duplicate-permission-"));
      t.after(() => fs.rmSync(work, { recursive: true, force: true }));
      const base = [...actorArgs("note", "maker", "find", "note:read"), "--record", "{}", "--claims", "{}"];
      for (const name of ["actor", "module", "action", "grants", "record", "claims"]) {
        const error = execute(work, runtime, [...base, "--" + name + "=" + privateFact], 1);
        assert.match(error, /supply each option only once/i);
      }
      assert.deepEqual(fs.readdirSync(work), []);
    },
  );
  test(
    runtime + " synthetic record facts distinguish creator, assignee and unrelated callers",
    {
      skip: runtime === "go" && !go && "Set KIMEPOP_GO for the paired service.",
    },
    (t) => {
      const { root, run } = fixture(t, runtime);
      const before = sourceHash(root);
      const exact = "claim:read,workflow:human,claim:assigned:case17";
      const check = (
        allowed,
        module,
        actor,
        grants,
        record = facts(module),
        type = "human",
        action = "find",
      ) => {
        const result = run(
          ...actorArgs(module, actor, action, grants),
          "--record",
          JSON.stringify(record),
          "--claims",
          JSON.stringify({ principalType: type, details: privateFact }),
        );
        assert.equal(
          result.split(" ")[0],
          allowed ? "allow" : "deny",
          [module, actor, type, action].join(" "),
        );
        assert.match(result, /Synthetic declaration check only/);
        assert.doesNotMatch(result, /case17/);
      };
      check(false, "note", "peer", "note:read");
      check(true, "note", "maker", "note:read");
      check(false, "note", "maker", "note:create");
      check(false, "note", "maker", "note:read", facts("note", ["maker"]));
      check(false, "claim", "peer", "claim:read,workflow:human");
      check(true, "claim", "maker", "claim:read,workflow:human");
      check(true, "claim", "peer", exact);
      check(false, "claim", "peer", exact, facts("claim", "maker", "other"));
      check(false, "claim", "peer", exact, facts("claim"), "service");
      check(false, "claim", "peer", "claim:read,claim:assigned:case17");
      check(false, "claim", "peer", "*,workflow:human");
      check(false, "claim", "peer", "claim:*,workflow:human");
      check(
        false,
        "claim",
        "peer",
        "claim:create,workflow:human,claim:assigned:case17",
        facts("claim"),
        "human",
        "create",
      );
      check(false, "claim", "peer", exact, facts("claim", "maker", ["case17"]));
      assert.equal(sourceHash(root), before);
    },
  );
}

test("Node synthetic facts reject malformed, repeated or conflicting identity inputs with no disclosure", (t) => {
  const { root, run } = fixture(t, "node");
  run("m", "widget", "--fields", "name:string!");
  const args = actorArgs("widget", "reviewer", "find", "widget:read");
  const before = sourceHash(root);
  const result = run(
    ...args,
    "--claims",
    JSON.stringify({ branch: "north", purpose: privateFact }),
    "--record",
    JSON.stringify({ branch: "north", owner: "reviewer" }),
  );
  assert.match(result, /^allow widget:read \(route grant\)/);
  assert.match(result, /no record scope/i);
  for (const extra of [
    ["--claims", '{"userId":"' + privateFact + '"}'],
    ["--claims", '{"permissions":["*"]}'],
    ["--claims", '{"grants":["workflow:human"]}'],
    ["--claims", '{"principalType":"human","principal\\u0054ype":"service"}'],
    ["--claims", "[]"],
    ["--record", "null"],
    ["--record", "{}", "--record", "{}"],
    ["--claims", "{}", "--claims", JSON.stringify({ details: privateFact })],
    ["--record", '{"malformed":"' + privateFact + '"'],
    ["--claims", '{"role":"reader","ROLE":"private"}'],
    ["--record", '{"nest":' + "[".repeat(100) + "]".repeat(100) + "}"],
    ["--claims", JSON.stringify({ note: "x".repeat(65536) })],
    ["--record", JSON.stringify({ note: "é".repeat(32768) })],
  ])
    assert.match(execute(root, "node", [...args, ...extra], 1), /synthetic|only once|actor/i);
  const noRecord = run(...actorArgs("claim", "peer", "find", "claim:read,workflow:human"));
  assert.match(noRecord, /^deny.*record/i);
  const file = path.join(root, "src/modules/widget/widget.spec.js");
  assert.equal(sourceHash(root), before);
  const original = fs.readFileSync(file, "utf8");
  const declaration = JSON.parse(require("../gui/source-inspector").staticNodeSpec(original).json);
  for (const key of ["accessRules", "queryPolicy", "contextPolicy"]) {
    fs.writeFileSync(
      file,
      "module.exports = " + JSON.stringify({ ...declaration, [key]: { details: privateFact } }),
    );
    assert.match(execute(root, "node", args, 1), /unsupported|Go runtime/i);
  }
});
