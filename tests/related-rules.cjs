const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { sample, generate } = require("./fixtures/workflow-service.cjs");
const service = require("./fixtures/related-rules.cjs");
const { normalizeSpec } = require("../utils/spec");
const skip = process.env.KP_OPERATIONS_LIVE !== "1";
const status = "@related.prior.status";
const input = { quantity: 2, cost: "15.00", evidence: "example" };
const condition = {
  any: [
    { field: status, op: "absent" },
    { field: status, op: "eq", value: "draft" },
  ],
};
const rule = { id: "parentDraft", condition, onWrite: true };
const configure = (m) => {
  m.fields.push({ name: "prior", type: "ref", arg: "claim", array: false, required: false });
  m.behavior.workflowPolicy.rules.push(rule);
};
const restricted = (m) => {
  m.behavior.recordScope = "assigned";
};
const lacksRuntime = (err) => /upgrade.*related/i.test(String(err.stderr));
const higher = "src/modules/claim/";
const linkArgs = [
  "add-module",
  "appeal",
  "--fields",
  "prior:ref(claim)!",
  "--statuses",
  "draft,submitted",
  "--module-options",
  JSON.stringify({
    transitions: { draft: ["submitted"], submitted: [] },
    workflowPolicy: {
      version: 1,
      rules: [{ id: rule.id, condition }],
      guards: [{ from: "draft", to: "submitted", rule: rule.id }],
    },
  }),
];

test("related status operands need a checked local scalar and a readable target with lifecycle states", async () => {
  const { plan, commands, moduleSpec } = await import("../gui/web/design.mjs");
  const { workflowRuleFields } = await import("../gui/web/domain.mjs");
  const design = await sample("node");
  configure(design.modules[0]);
  const additions = commands(plan(design)).find((a) => a.includes("--module-options"));
  assert.deepEqual(
    JSON.parse(additions[additions.indexOf("--module-options") + 1]).workflowPolicy.rules.at(-1),
    rule,
  );
  const field = { type: "ref", to: "claim" };
  const raw = { name: "appeal", fields: { prior: field }, workflowPolicy: { version: 1, rules: [rule] } };
  assert.doesNotThrow(() => normalizeSpec(raw));
  for (const extra of [
    { check: false },
    { array: true },
    { internal: true },
    { hierarchyDepth: 2 },
    { copy: { copied: "quantity" } },
    { classification: "restricted", readPermission: "claim:read", writePermission: "claim:edit" },
  ]) {
    assert.throws(
      () => normalizeSpec({ ...raw, fields: { prior: { ...field, ...extra } } }),
      /protected|public|checked|copy|hierarchy|restricted/i,
    );
  }
  const target = moduleSpec("request");
  target.fields = [{ name: "label", type: "string", required: true, array: false }];
  target.statuses = [];
  design.modules[0].fields.at(-1).arg = target.name;
  design.modules.push(target);
  const offersStatus = () =>
    workflowRuleFields(design.modules[0], "node:sqlite", design).some((f) => f.name === status);
  assert.equal(offersStatus(), false, "omit a target without status");
  assert.throws(() => plan(design), /related status.*status/i);
  target.statuses = ["draft", "done"];
  target.behavior = { actions: ["list", "create"] };
  assert.equal(offersStatus(), false, "omit a target without Find");
  assert.throws(() => plan(design), /related status.*find/i);
  target.behavior.actions.push("find");
  assert.equal(offersStatus(), true);
  target.service = "other";
  assert.equal(offersStatus(), false, "do not substitute a different owner");
  delete target.service;
  assert.doesNotThrow(() => plan(design));
});

test("copying a related rule requires a readable, local status at the destination", async () => {
  const { field, moduleSpec } = await import("../gui/web/design.mjs");
  const { eligibleRules, copyRule } = await import("../gui/web/rule-library.mjs");
  const design = await sample("node");
  configure(design.modules[0]);
  const consumer = moduleSpec("appeal");
  const target = moduleSpec("caseFile");
  consumer.fields = [{ ...field("source", "ref"), arg: target.name }];
  target.fields = [field("title", "string")];
  target.statuses = ["draft", "open"];
  target.behavior = { actions: ["list", "find"] };
  design.modules.push(target, consumer);
  const original = structuredClone(consumer);
  const find = () => eligibleRules(design, consumer).find(item => item.rule.id === rule.id);
  const selection = find();
  assert.deepEqual(selection.inputs[0].choices, ["@related.source.status"]);
  const copy = () => copyRule(design, consumer, selection,
    { id: "myRule", mapping: { [status]: "@related.source.status" } });
  for (const blocked of [{ statuses: [] }, { behavior: { actions: ["list"] } }, { service: "elsewhere" }]) {
    const before = structuredClone(target);
    Object.assign(target, blocked);
    assert.equal(find()?.inputs[0].choices?.length || 0, 0, "omit an inaccessible link when mapping a copy");
    assert.throws(copy, /changed|reopen/i);
    assert.deepEqual(consumer, original);
    delete target.service;
    Object.assign(target, before);
  }
  assert.doesNotThrow(copy);
});

test(
  "related status reads are current and mandatory on unchanged links and every bulk item",
  { skip, timeout: 230000 },
  async (t) => {
    const { request } = await service(t, "node", configure);
    const create = async (body) => {
      const res = await request("author", "POST", "", body);
      assert.equal(res.code, 201);
      return res.data.claimId;
    };
    const prior = await create(input);
    const other = await create(input);
    const child = await create({ ...input, prior });
    const link = { ...input, prior };
    assert.equal((await request("author", "POST", "", link, ["claim:create"])).code, 403);
    const submit = (id) => request("author", "PATCH", "/" + id + "/status", { status: "submitted" });
    assert.equal((await submit(prior)).code, 200);
    assert.equal((await submit(child)).code, 422, "re-read the saved link for a later command");
    assert.equal((await request("author", "GET", "/" + child)).data.status, "draft");
    assert.equal((await request("author", "POST", "", link)).code, 422);
    const before = (await request("author", "GET")).data;
    assert.equal(
      (await request("author", "POST", "/bulk", { items: [{ ...input, prior: other }, link] })).code,
      422,
    );
    const after = (await request("author", "GET")).data;
    assert.ok(Array.isArray(after) && after.length === 3);
    assert.deepEqual(
      after.map((r) => r.claimId),
      before.map((r) => r.claimId),
    );
    assert.doesNotMatch(JSON.stringify(after), /@related/);
    const dependent = await create({ ...input, prior: other });
    const archive = await request("author", "PATCH", "/" + other + "/archive", { reason: "fixture" });
    assert.equal(archive.code, 200);
    assert.equal((await submit(dependent)).code, 403, "an archived link cannot satisfy Is absent");
    assert.equal((await request("author", "GET", "/" + dependent)).data.status, "draft");
  },
);

test(
  "related status creation rejects missing lifecycle states and disabled Find before writing a module",
  { skip, timeout: 180000 },
  async (t) => {
    const { root, workspace, run } = await generate(t, "node");
    run("add-module", "label", "--fields", "title:string!");
    run(
      "add-module",
      "locked",
      "--fields",
      "title:string!",
      "--statuses",
      "draft,submitted",
      "--module-options",
      JSON.stringify({ actions: ["list", "create"] }),
    );
    for (const [target, issue] of [
      ["label", /related status.*status/i],
      ["locked", /related status.*find/i],
    ]) {
      const before = workspace.read();
      const args = linkArgs.map((arg) => arg.replace("ref(claim)", "ref(" + target + ")"));
      assert.throws(
        () => run(...args),
        (e) => issue.test(String(e.stderr)),
      );
      assert.equal(workspace.read().revision, before.revision);
      assert.equal(fs.existsSync(path.join(root, "src/modules/appeal")), false);
    }
  },
);

test(
  "related status proposals refuse an old writer until a reviewed upgrade, preserving authored policy",
  { skip, timeout: 200000 },
  async (t) => {
    const { root, workspace, run, env } = await generate(t, "node", configure);
    const hook = path.join(root, higher, "policies/claim.policy.js");
    fs.appendFileSync(hook, "\n// Keep this local decision.\n");
    const authored = fs.readFileSync(hook);
    const file = "src/core/builders/buildMakeRepository.js";
    const body = fs.readFileSync(path.join(root, file), "utf8");
    const old = body.replace("module.exports.supportsRelatedStatus = true;", "");
    assert.ok(old !== body);
    fs.writeFileSync(path.join(root, file), old);
    const before = workspace.read();
    const start = () =>
      execFileSync(
        process.execPath,
        [
          "-e",
          "require('./src/modules/claim/_generated/schema.js').applyClaimIndexes(new (require('mongoose').Schema)())",
        ],
        { cwd: root, env, stdio: "pipe" },
      );
    assert.throws(start, lacksRuntime);
    await assert.rejects(workspace.review(before.revision, before.design), /upgrade.*related/i);
    assert.throws(() => run("generate"), lacksRuntime);
    assert.throws(() => run(...linkArgs), lacksRuntime);
    assert.equal(fs.existsSync(path.join(root, "src/modules/appeal")), false);
    assert.equal(workspace.read().revision, before.revision);
    const approval = await workspace.review(before.revision, before.design, "upgrade");
    assert.ok(approval.files.some((f) => f.path === file));
    assert.equal(workspace.read().revision, before.revision);
    workspace.apply(approval.id);
    assert.ok(fs.readFileSync(path.join(root, file), "utf8") === body);
    assert.deepEqual(fs.readFileSync(hook), authored);
    const after = workspace.read();
    assert.deepEqual(after.design.modules[0].behavior.workflowPolicy.rules.at(-1), rule);
    assert.equal((await workspace.review(after.revision, after.design)).files.length, 0);
    run("generate");
    start();
    assert.deepEqual(fs.readFileSync(hook), authored);
  },
);

test(
  "related status checks preserve target scope and authored decisions on later commands",
  { skip, timeout: 230000 },
  async (t) => {
    const { root, env, workspace, run, server, request } = await service(t, "node", restricted);
    const grants = ["claim:*", "workflow:human"];
    const target = await request("maker", "POST", "", input, grants);
    assert.equal(target.code, 201);
    const prior = target.data.claimId;
    await server.stop();
    run(...linkArgs);
    const restart = () => server.start(workspace.read().design, "test", new AbortController().signal, []);
    await restart();
    const actor = ["appeal:*", "claim:read", "workflow:human"];
    const call = async (userId, permissions, method, suffix, body) => {
      const auth = require("jsonwebtoken").sign({ userId, permissions }, env.JWT_SECRET, { expiresIn: "1m" });
      const res = await fetch(server.origin() + "/api/v1/appeals" + suffix, {
        method,
        redirect: "error",
        headers: { authorization: "Bearer " + auth, "content-type": "application/json" },
        body: body && JSON.stringify(body),
      });
      const data = await res.json();
      if (res.status >= 400) {
        const text = JSON.stringify(data);
        assert.equal(text.includes(prior), false);
        assert.doesNotMatch(text, /draft|parentDraft|@related|private policy/i);
      }
      return { code: res.status, data: data.data };
    };
    const result = await call("maker", actor, "POST", "", { prior });
    assert.equal(result.code, 201);
    const route = "/" + result.data.appealId;
    const submit = (user, permissions = actor) =>
      call(user, permissions, "PATCH", route + "/status", { status: "submitted" });
    assert.equal((await submit("peer")).code, 403, "other owner with read grant");
    assert.equal((await submit("maker", ["appeal:*", "workflow:human"])).code, 403, "owner without target grant");
    const hook = path.join(root, higher, "policies/claim.policy.js");
    const saved = fs.readFileSync(hook, "utf8");
    const denial = saved.replace(/return true; \/\/ kimepop:policy-stub.*/, 'throw Error("private policy");');
    assert.notEqual(denial, saved);
    await server.stop();
    fs.writeFileSync(hook, denial);
    run("generate");
    assert.ok(fs.readFileSync(hook, "utf8") === denial);
    await restart();
    assert.equal((await submit("maker")).code, 403, "custom denial suppresses details");
    assert.equal((await call("maker", actor, "GET", route)).data.status, "draft");
    await server.stop();
    const approval = saved.replace(
      /return true; \/\/ kimepop:policy-stub.*/,
      'claim.status = "submitted"; return true;',
    );
    fs.writeFileSync(hook, approval);
    await restart();
    assert.equal((await submit("maker")).code, 200);
    assert.equal((await call("maker", actor, "GET", route)).data.status, "submitted");
    // The policy is also run on ordinary GETs. Put the original read
    // policy back before using a fresh process to verify stored state.
    await server.stop();
    fs.writeFileSync(hook, saved);
    await restart();
    assert.equal(
      (await request("maker", "GET", "/" + prior, undefined, grants)).data.status,
      "draft",
      "an authorization callback cannot change the stored target or substitute the fact",
    );
  },
);
