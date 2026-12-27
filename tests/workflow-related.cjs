const test = require("node:test");
const assert = require("node:assert/strict");
const service = require("./fixtures/related-rules.cjs");
const related = "@related.prior.status";
const condition = { field: related, op: "eq", value: "submitted" };
const policy = { version: 1, rules: [{ id: "submittedParent", condition }] };
test("only checked local scalar links expose a status to Go and Node rules", async () => {
  const { validateBehavior } = await import("../gui/web/domain.mjs");
  const source = {
    name: "claim",
    fields: [{ name: "prior", type: "ref", arg: "claim" }],
    statuses: [],
    behavior: { workflowPolicy: policy },
  };
  for (const driver of ["go:sqlite", "node:sqlite", "node:postgres", "node:mysql", "node:mongodb"]) {
    validateBehavior(source, driver);
    for (const change of [
      { options: { check: false } },
      { array: true },
      { readPermission: "claim:private" },
      { writePermission: "claim:update" },
      { type: "string" },
      { parent: true },
      { internal: true },
      { visibleWhen: { field: "open", value: true } },
      { externalContract: "outside" },
    ]) {
      assert.throws(
        () => validateBehavior({ ...source, fields: [{ ...source.fields[0], ...change }] }, driver),
        /public|protected/,
      );
    }
  }
});
for (const runtime of ["go", "node"]) test(
  "generated " + runtime + " resolves related status on each guarded command and enforces find and tenant access",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO),
    timeout: 180000,
  },
  async (t) => {
    let authority;
    const { request, env } = await service(t, runtime, (m) => {
      m.fields.push({ name: "prior", type: "ref", arg: "claim", array: false, required: false });
      const p = m.behavior.workflowPolicy;
      p.rules.push({
        id: "submittedParent",
        condition: { any: [{ field: related, op: "absent" }, condition] },
      });
      p.guards[0].rule = "submittedParent";
    }, {
      async reviewerIssuer(fixture, settings) {
        authority = { ...settings };
        const issue = await require("./fixtures/reviewer-issuer.cjs").reviewerIssuer(fixture, authority);
        Object.assign(settings, authority);
        return issue;
      },
    });
    const create = async (prior) => {
      const out = await request("author", "POST", "", {
        quantity: 2,
        cost: "15.00",
        evidence: "example",
        prior,
      });
      assert.equal(out.code, 201);
      return out.data.claimId;
    };
    const parent = await create(),
      child = await create(parent);
    const submit = (id, permissions) =>
      request("author", "PATCH", "/" + id + "/status", { status: "submitted" }, permissions);
    assert.equal((await submit(child)).code, 422);
    assert.equal((await submit(parent)).code, 200);
    assert.equal((await submit(child, ["claim:changeStatus"])).code, 403);
    authority.TENANT_ID = "different";
    try { assert.ok([401, 403].includes((await submit(child)).code)); }
    finally { authority.TENANT_ID = env.TENANT_ID; }
    assert.equal((await request("author", "GET", "/" + child)).data.status, "draft");
    const result = await submit(child);
    assert.equal(result.code, 200);
    assert.equal(result.data.status, "submitted");
    assert.doesNotMatch(JSON.stringify(result.data), /@related/);
  },
);

test(
  "a previous Go project requires a runtime upgrade before reviewing related facts",
  {
    skip: !process.env.KIMEPOP_PREVIOUS_GO || !process.env.KIMEPOP_GUI_TEST_GO,
    timeout: 180000,
  },
  async (t) => {
    const fs = require("node:fs"),
      path = require("node:path");
    const { execFileSync } = require("node:child_process");
    const current = process.env.KIMEPOP_GUI_TEST_GO;
    const { generate } = require("./fixtures/workflow-service.cjs");
    let project;
    try {
      process.env.KIMEPOP_GUI_TEST_GO = process.env.KIMEPOP_PREVIOUS_GO;
      project = await generate(t, "go", (m) =>
        m.fields.push({ name: "prior", type: "ref", arg: "claim", array: false, required: false }),
      );
    } finally {
      process.env.KIMEPOP_GUI_TEST_GO = current;
    }
    const { root, env } = project;
    const run = (...args) => execFileSync(current, args, { cwd: root, env, stdio: "pipe" });
    const open = () => require("../gui/project")(root, [current]);
    const authored = path.join(root, "internal/modules/claim/customer_test.go");
    const original = 'package module\n\nimport "testing"\n\nfunc TestCustomer(t *testing.T) {}\n';
    fs.writeFileSync(authored, original, { flag: "wx" });
    const propose = async (ws, declareFinal = false) => {
      const read = ws.read();
      const p = read.design.modules[0].behavior.workflowPolicy;
      p.version++;
      if (declareFinal) p.finalStatuses = ["approved"];
      p.rules.push({ id: "submittedParent", condition });
      p.guards[0].rule = "submittedParent";
      return ws.review(read.revision, read.design);
    };
    const before = open().read().revision;
    const edit = open();
    const snapshot = edit.read();
    const workflow = snapshot.design.modules[0].behavior.workflowPolicy;
    workflow.version++;
    workflow.finalStatuses = ["approved"];
    await assert.rejects(edit.review(snapshot.revision, snapshot.design), /upgrade.*final status/i);
    assert.equal(open().read().revision, before);
    await assert.rejects(propose(open()), /upgrade|runtime/i);
    assert.equal(open().read().revision, before);
    run("upgrade", "--dry-run", "--allow-dirty");
    assert.equal(open().read().revision, before);
    run("upgrade", "--allow-dirty");
    const ws = open();
    ws.apply((await propose(ws, true)).id);
    const saved = ws.read();
    assert.deepEqual(saved.design.modules[0].behavior.workflowPolicy.rules.at(-1).condition, condition);
    assert.deepEqual(saved.design.modules[0].behavior.workflowPolicy.finalStatuses, ["approved"]);
    for (let n = 0; n < 2; n++) {
      run("generate");
      assert.equal(open().read().revision, saved.revision);
      assert.equal(fs.readFileSync(authored, "utf8"), original);
    }
    execFileSync("go", ["test", "-count=1", "./internal/modules/claim"], { cwd: root, env, stdio: "pipe" });
  },
);
