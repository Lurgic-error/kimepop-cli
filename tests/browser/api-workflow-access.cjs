// Generated workflow evidence from real Studio requests. Both operators have
// the same explicit grants, including approval. Only the identity changes.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const jwt = require("jsonwebtoken");
const { browserType } = require("./fixture-engine.cjs");
const { generate } = require("../fixtures/workflow-service.cjs");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");
const gui = require("../../gui/server");

async function claimConsole(t, runtime, { adjust, prepare, traffic, checkedIssuer } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-studio-workflow-"));
  const original = process.env;
  const go = original.KIMEPOP_GUI_TEST_GO || original.KIMEPOP_GO || "kimepop-go";
  const environment = (env) => ({
    ...env,
    KIMEPOP_GUI_TEST_GO: go,
    KIMEPOP_GO: go,
    ...Object.fromEntries(["GOFLAGS", "GOPROXY"].filter((k) => original[k]).map((k) => [k, original[k]])),
  });
  process.env = environment(testEnvironment(original, temp));
  let browser, server, running, session, revision, origin;
  t.after(async () => {
    try {
      await browser?.close();
      if (running) await manage("stop");
    } finally {
      if (server) {
        server.close();
        await once(server, "close");
      }
      process.env = original;
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
  const { root, run, env, workspace } = await generate(t, runtime, adjust);
  prepare?.(root, run);
  const issue = checkedIssuer && await require("../fixtures/reviewer-issuer.cjs").reviewerIssuer(t, env);
  if (traffic) env.KIMEPOP_TRAFFIC_POLICY = JSON.stringify(traffic);
  process.env = environment(env);
  run("migrate", "create", "initial");
  run("migrate", "apply");
  const capture = t.mock.method(console, "log", (message) => {
    const match = String(message).match(/#project=([a-f0-9-]+)/);
    if (match) session = match[1];
  });
  server = await gui({ port: "0", project: root });
  capture.mock.restore();
  assert.ok(session);
  origin = "http://127.0.0.1:" + server.address().port;
  async function command(resource, args) {
    const response = await fetch(origin + "/" + resource, {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-kimepop-session": session, connection: "close" },
      body: JSON.stringify({ revision, ...args }),
    });
    assert.equal(response.status, 200, resource + " " + (args?.action || ""));
    return response.json();
  }
  async function manage(action) {
    const id = randomUUID();
    await command("operations", { action, id, confirmed: true });
    for (let attempt = 0; attempt < 1200; attempt++) {
      const state = await command("operations", { action: "status" });
      const job = state.runs.find((r) => r.id === id);
      if (job?.finished) {
        assert.equal(job.status, "Passed", action);
        return;
      }
      await delay(100);
    }
    throw Error("Workflow service operation timed out");
  }
  revision = (await command("project")).revision;
  await manage("start");
  running = true;
  const permissions = [
    "claim:read",
    "claim:create",
    "claim:update",
    "claim:changeStatus",
    "role:finance",
    "claims:approve",
    "workflow:human",
  ];
  const assume = (userId, grants = permissions, scope = {}) =>
    command("admin", {
      action: "bearer",
      token: issue ? issue(userId, grants, scope) :
        jwt.sign({ ...scope, userId, permissions: grants }, env.JWT_SECRET, { expiresIn: "10m" }),
    });
  const grantsFor = async (...ids) => {
    const { routes } = await command("admin", { action: "describe" });
    return ids.map((id) => {
      const grant = routes.find((r) => r.id === id)?.permission;
      assert.ok(grant && !grant.includes("*"), "Missing an explicit permission for " + id);
      return grant;
    });
  };
  const errors = [];
  browser = await browserType.launch();
  async function tab(moduleName = "claim", resource = "/api/v1/claims", key = "claimId") {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 940 },
      colorScheme: runtime === "go" ? "dark" : "light",
      reducedMotion: "reduce",
    });
    page.on("pageerror", (err) => errors.push(err.name));
    page.setDefaultTimeout(15000);
    const button = (name) => page.getByRole("button", { name, exact: true }).last();
    const field = (name) => page.getByLabel(name, { exact: true }).last();
    const send = () => button("Send request").click();
    const serviceResponse = () =>
      page.waitForResponse((r) => r.url().endsWith("/admin") && r.request().postDataJSON()?.action === "call");
    async function open(method, id, status) {
      await page.goto("about:blank");
      const endpoint = method + " " + resource + (id ? "/{" + key + "}" : "") + (status ? "/status" : "");
      const query = new URLSearchParams({ view: "api", module: moduleName, endpoint });
      await page.goto(origin + "/?" + query + "#project=" + session).catch(() => {
        throw Error("Could not open the workflow console");
      });
      await button("Endpoint · " + endpoint).waitFor();
      if (id) await field(key).fill(id);
    }
    async function get(id, expected = 200) {
      await open("GET", id, false);
      const [response] = await Promise.all([serviceResponse(), send()]);
      assert.equal(response.status(), 200, "The console did not obtain a service response");
      assert.equal((await response.json()).status, expected, "Generated GET response");
      await page.getByRole("heading", { name: "HTTP " + expected, exact: true }).waitFor();
      const result = JSON.parse(await page.locator(".adm-code").last().innerText());
      if (expected >= 400) assert.ok(result.data == null && result.error?.code);
      else if (id) assert.ok(result.data?.[key] === id, "A different record was returned");
      else assert.ok(Array.isArray(result.data));
      return result;
    }
    const read = async (id) => (await get(id)).data;
    async function review(id, body) {
      const method = id ? "PATCH" : "POST";
      await open(method, id, Boolean(body.status || body.reviewTask));
      const draft = JSON.stringify(body);
      await field("JSON body").fill(draft);
      await send();
      const dialog = page.getByRole("dialog", { name: "Review API write" });
      assert.ok((await dialog.innerText()).includes(id || resource), "The reviewed target was missing");
      return async () => {
        const [response] = await Promise.all([
          serviceResponse(),
          dialog.getByRole("button", { name: "Send " + method, exact: true }).click(),
        ]);
        if (response.status() === 409) {
          // The companion serializes writes. A busy companion has not sent
          // this attempt to the service. Keep its draft visible in that tab.
          const conflict =
            "The console is busy. This request was not sent. Check the latest record before trying again.";
          assert.equal(await response.text(), conflict);
          await page.getByText(conflict, { exact: true }).waitFor();
          assert.ok((await field("JSON body").inputValue()) === draft);
          return { status: 409, source: "console" };
        }
        assert.equal(response.status(), 200);
        const receipt = await response.json();
        const { status, state, body: result } = receipt;
        if (status >= 400) {
          assert.equal(state, "rejected");
          assert.ok(
            result?.data == null && result?.error?.code,
            "A rejection must have an error without record data",
          );
          await page.getByText(new RegExp("^HTTP " + status + " · ")).waitFor();
          assert.ok((await field("JSON body").inputValue()) === draft, "A rejected draft changed");
        } else {
          assert.equal(state, "complete");
          await page.getByRole("heading", { name: "HTTP " + status, exact: true }).waitFor();
        }
        return { status, source: "service", data: result?.data };
      };
    }
    async function write(id, body, status) {
      const result = await (await review(id, body))();
      assert.equal(result.source, "service");
      assert.equal(result.status, status, body.status || "write");
      return result.data;
    }
    async function records() {
      await page.goto("about:blank");
      await page.goto(origin + "/?view=records&module=" + moduleName + "#project=" + session).catch(() => {
        throw Error("Could not open the workflow console");
      });
      await field("Search Records").waitFor();
    }
    return { read, get, review, write, page, records };
  }
  async function revise(change) {
    await manage("stop");
    running = false;
    const saved = workspace.read();
    change(saved.design.modules[0].behavior.workflowPolicy);
    const proposal = await workspace.review(saved.revision, saved.design);
    workspace.apply(proposal.id);
    run("generate");
    // The Node migration ledger also covers generated workflow bindings.
    // Record the source revision before asking the service to accept writes.
    if (runtime === "node") {
      run("migrate", "create", "review-assignment");
      run("migrate", "apply");
    }
    revision = (await command("project")).revision;
    await manage("start");
    running = true;
  }
  function ageRecord(id) {
    // Make one synthetic record overdue without changing application time
    // or its policy digest. Exercise reads and every decision through HTTP.
    const sqlite = require("better-sqlite3")(env.DATABASE_URL);
    const [table, payload] = runtime === "go" ? ["kp_records", "data"] : ["kp_documents", "payload"];
    try {
      const changed = sqlite.prepare("UPDATE " + table + " SET " + payload + "=json_set(" + payload +
        ", '$.metadata.workflow.enteredAt', '2025-01-02T08:00:00.000Z') WHERE json_extract(" + payload +
        ", '$.claimId')=?").run(id);
      assert.equal(changed.changes, 1);
    } finally { sqlite.close(); }
  }
  return { tab, assume, grantsFor, errors, revise, ageRecord };
}

for (const runtime of ["node", "go"])
  test(runtime + " Records filters overdue items and requires the exact escalation on a current decision", async t => {
    const { tab, assume, errors, ageRecord } = await claimConsole(t, runtime, {
      checkedIssuer: true,
      adjust(m) {
        Object.assign(m.behavior.workflowPolicy.guards[0], { withinMinutes: 30, escalation: "claims:escalate", reason: true });
      },
    });
    await assume("maker");
    const { page, write, read, records } = await tab();
    const create = () => write(null, { quantity: 1, cost: "10.01", evidence: "synthetic" }, 201);
    const due = await create();
    const future = await create();
    ageRecord(due.claimId);
    const access = ["claim:read", "claim:changeStatus"];
    const button = (name, root = page) => root.getByRole("button", { name, exact: true }).last();
    const row = id => page.locator(".adm-table tbody tr").filter({ hasText: id });
    const open = async () => {
      await records();
      await button("Overdue").press("Enter");
      await row(due.claimId).waitFor();
      assert.equal(await row(future.claimId).count(), 0);
      assert.equal(await button("Overdue").getAttribute("aria-pressed"), "true");
      await row(due.claimId).getByRole("button", { name: "View record" }).click();
      await button("Change status").click();
    };
    await assume("reviewer", [...access, "claims:*"]);
    await write(due.claimId, { status: "submitted", reason: "Verified", version: due.version }, 403);
    await open();
    const dialog = page.locator("dialog[open]").last();
    await dialog.getByText(/requires claims:escalate/i).waitFor();
    assert.equal(await button("Review decision").isDisabled(), true);
    await page.keyboard.press("Escape");
    await button("Done").click();
    assert.equal((await read(due.claimId)).version, due.version);
    await assume("escalation-reviewer", [...access, "claims:escalate"]);
    await open();
    const reason = page.getByLabel("Decision reason", { exact: true });
    await reason.fill("Checked the delayed claim");
    await button("Review decision").click();
    const check = page.getByRole("dialog", { name: "Change one record" });
    const summary = await check.innerText();
    for (const fact of [due.claimId, "claims:escalate", "2025-01-02T08:30", "Checked the delayed claim"])
      assert.ok(summary.includes(fact), "A deadline confirmation omitted an affected record fact");
    await button("Cancel", check).click();
    assert.equal(await reason.inputValue(), "Checked the delayed claim");
    await button("Review decision").click();
    await button("Apply status", check).click();
    await page.getByText(/No overdue records on this page/i).waitFor();
    assert.equal((await read(due.claimId)).status, "submitted");
    assert.equal((await read(future.claimId)).status, "draft");
    await records();
    await page.setViewportSize({ width: 320, height: 900 });
    await page.evaluate(() => document.documentElement.style.fontSize = "200%");
    await button("Record selection · All records").press("Enter");
    await page.getByRole("option", { name: "Review tasks", exact: true }).click();
    await button("Record selection · Review tasks").waitFor();
    await row(due.claimId).waitFor();
    const filters = page.getByRole("group", { name: "Record selection" });
    assert.ok(await filters.evaluate(el => el.scrollWidth <= el.clientWidth + 2 &&
      [...el.children].every(b => b.scrollWidth <= b.clientWidth + 2 && b.scrollHeight <= b.clientHeight + 2) &&
      [...el.children].filter(b => b.offsetHeight > 0).length === 1));
    if (process.env.KP_EVIDENCE) await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-deadlines-filter.png") });
    assert.deepEqual(errors, []);
  });

for (const runtime of ["node", "go"])
  test(runtime + " Records explains the live IAM requirement without hiding ordinary transitions", async t => {
    const { tab, assume, errors } = await claimConsole(t, runtime, {
      adjust(claim) {
        const guard = claim.behavior.workflowPolicy.guards[1];
        guard.reviewers = [{ permission: "review:legal", count: 1 }];
        guard.claimMinutes = 30;
      },
    });
    await assume("maker");
    const { write, page, records } = await tab();
    const { claimId } = await write(null, {
      quantity: 1, cost: "10.01", verified: true, signedRef: "example-signature", evidence: "example-evidence",
    }, 201);
    await write(claimId, { status: "submitted", version: 1 }, 200);
    await assume("applicant", ["claim:read", "claim:changeStatus", "workflow:human", "role:finance", "claims:approve", "review:legal"]);
    await records();
    const row = page.locator(".adm-table tbody tr").filter({ hasText: claimId });
    assert.match(await row.innerText(), /Live IAM required/);
    await row.getByRole("button", { name: "View record" }).click();
    const button = name => page.getByRole("button", { name, exact: true }).last();
    await button("Change status").waitFor();
    assert.equal(await button("Review task").count(), 0);
    await page.getByText(/Enable account policy.*sign in/i).waitFor();
    await button("Change status").click();
    await button("Next status · returned").press("Enter");
    assert.equal(await page.getByRole("option", { name: "approved", exact: true }).count(), 0);
    assert.deepEqual(errors, []);
  });

for (const runtime of ["node", "go"])
  test(runtime + " Records adopts an earlier workflow once and keeps its open reviews blocked", async t => {
    const { tab, assume, errors, revise } = await claimConsole(t, runtime, {
      checkedIssuer: true,
      adjust(claim) {
        claim.behavior.workflowPolicy.guards[1].reviewers = [{ permission: "review:legal", count: 2 }];
      },
    });
    const migration = ["claim:read", "claim:changeStatus", "workflow:human", "workflow:migrate"];
    await assume("maker");
    const { read, write, page, records } = await tab();
    const seed = async () => {
      const { claimId } = await write(null, {
        quantity: 1, cost: "10.01", verified: true, signedRef: "example-signature", evidence: "example-evidence",
      }, 201);
      await write(claimId, { status: "submitted", version: 1 }, 200);
      return claimId;
    };
    const ready = await seed();
    const pending = await seed();
    await assume("reviewer", ["claim:read", "claim:changeStatus", "workflow:human", "role:finance", "claims:approve", "review:legal"]);
    const prior = await write(pending, { status: "approved", reason: "First review", version: 2 }, 200);
    assert.equal(prior.metadata.workflow.pending.votes.length, 1);
    await page.goto("about:blank");
    await revise(policy => {
      policy.version = 2;
      policy.migrateFrom = 1;
      policy.guards[1].claimMinutes = 30;
    });
    const row = id => page.locator(".adm-table tbody tr").filter({ hasText: id });
    const button = name => page.getByRole("button", { name, exact: true }).last();
    const details = id => row(id).getByRole("button", { name: "View record" }).click();
    const dialog = page.getByRole("dialog", { name: "Adopt workflow policy", exact: true });
    const reason = dialog.getByLabel("Adoption reason", { exact: true });
    const check = async (actor, code) => {
      await assume(actor, migration);
      await records();
      assert.match(await row(ready).innerText(), /Policy v1.*v2/);
      assert.match(await row(pending).innerText(), /Policy v1.*open review/i);
      await details(pending);
      await button("Done").waitFor();
      for (const label of ["Review task", "Adopt policy", "Change status"])
        assert.equal(await button(label).count(), 0);
      await button("Done").click();
      await details(ready);
      await button("Adopt policy").press("Enter");
      await reason.waitFor();
      assert.ok(await reason.evaluate(input => input.required));
      const text = "Review the policy revision";
      await reason.fill(text);
      await button("Review adoption").click();
      const preview = page.locator("dialog[open]").last();
      const summary = await preview.innerText();
      for (const value of [ready, "submitted", "v1", "v2", text]) assert.ok(summary.includes(value));
      assert.match(summary, /no vote/i);
      await preview.getByRole("button", { name: "Cancel" }).click();
      assert.equal(await reason.inputValue(), text);
      await button("Review adoption").click();
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith("/admin") && r.request().postDataJSON()?.confirmed),
        preview.getByRole("button", { name: "Adopt policy", exact: true }).click(),
      ]);
      const sent = response.request().postDataJSON();
      assert.equal(sent.params.claimId, ready);
      assert.deepEqual(sent.body, { status: "submitted", reason: text, version: 2 });
      assert.equal((await response.json()).status, code);
      if (code === 403) {
        await dialog.getByText(/^HTTP 403/).waitFor();
        assert.equal(await reason.inputValue(), text);
        await page.keyboard.press("Escape");
        await button("Discard changes").click();
        await button("Done").click();
      }
    };
    await check("maker", 403);
    assert.equal((await read(ready)).version, 2);
    await check("officer", 200);
    await page.getByText(/^Policy v2 adopted/).waitFor();
    assert.match(await row(ready).innerText(), /Awaiting request/);
    await details(ready);
    await button("Review task").waitFor();
    assert.equal(await button("Adopt policy").count(), 0);
    await button("Done").click();
    const after = await read(ready);
    assert.equal(after.status, "submitted");
    assert.equal(after.version, 3);
    assert.equal(after.metadata.workflow.version, 2);
    assert.equal(after.metadata.workflow.migratedFrom, 1);
    assert.deepEqual((await read(pending)).metadata.workflow, prior.metadata.workflow);
    assert.deepEqual(errors, []);
  });

for (const runtime of ["node", "go"])
  test(runtime + " Records routes a claimed review and verifies reassignment before voting", async t => {
    const { tab, assume, errors } = await claimConsole(t, runtime, {
      checkedIssuer: true,
      adjust(claim) {
        const guard = claim.behavior.workflowPolicy.guards[1];
        guard.reviewers = [{ permission: "review:legal", count: 1 }];
        guard.claimMinutes = 30;
      },
    });
    const base = ["claim:read", "claim:changeStatus", "role:finance", "claims:approve", "workflow:human"];
    const reviewer = [...base, "review:legal"];
    const coordinator = [...base, "workflow:assign"];
    await assume("maker");
    const { read, write, page, records } = await tab();
    const { claimId } = await write(null, {
      quantity: 1, cost: "10.01", verified: true, signedRef: "example-signature", evidence: "example-evidence",
    }, 201);
    await write(claimId, { status: "submitted", version: 1 }, 200);
    const button = name => page.getByRole("button", { name, exact: true }).last();
    const row = page.locator(".adm-table tbody tr").filter({ hasText: claimId });
    const dialog = page.getByRole("dialog", { name: "Review task", exact: true });
    const field = name => dialog.getByLabel(name, { exact: true });
    const ref = field("Case reference");
    const reason = field("Decision reason");
    const evidence = async name => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, runtime + "-claims-" + name + ".png") });
    };
    const open = async (actor, grants, hint) => {
      await assume(actor, grants);
      await records();
      await row.waitFor();
      assert.ok((await row.innerText()).includes(hint), "The record queue must show " + hint);
      await row.getByRole("button", { name: "View record" }).click();
      await button("Review task").press("Enter");
      await dialog.waitFor();
    };
    const choose = async caption => {
      const current = dialog.getByRole("button", { name: /^Review action · / });
      if ((await current.getAttribute("aria-label")) === "Review action · " + caption) return;
      await current.press("Enter");
      await page.getByRole("option", { name: caption, exact: true }).press("Enter");
    };
    const commit = async (verb, action, value, version, code = 200) => {
      await choose(verb);
      await (action ? ref : reason).fill(value);
      await button("Review decision").click();
      const preview = page.locator("dialog[open]").last();
      const summary = await preview.innerText();
      for (const label of [claimId, "approved", value, "Version", String(version)])
        assert.ok(summary.includes(label), "Confirm the record, action, reason and reviewed version");
      if (action) assert.ok(/no vote/i.test(summary));
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith("/admin") && r.request().postDataJSON()?.confirmed),
        preview.getByRole("button", { name: verb, exact: true }).click(),
      ]);
      const sent = response.request().postDataJSON();
      assert.equal(sent.params.claimId, claimId);
      const payload = action ? { reviewTask: { action, to: "approved" } } : { status: "approved" };
      assert.deepEqual(sent.body, { ...payload, version, reason: value });
      assert.equal((await response.json()).status, code);
      if (code === 200) {
        // The dialog closes before the authenticated refresh completes. Wait
        // for its receipt before changing the console's signed-in account.
        await dialog.waitFor({ state: "hidden" });
        await page.getByText(action ? /No vote recorded\. Status remains submitted/ : /^Status changed to approved\./).waitFor();
      } else {
        await dialog.getByText(/^HTTP 403/).waitFor();
        assert.equal(await (action ? ref : reason).inputValue(), value);
        await page.keyboard.press("Escape");
        await button("Discard changes").click();
      }
    };
    await open("first", reviewer, "Awaiting request");
    await ref.fill("bad case name");
    await button("Review decision").click();
    await dialog.getByRole("alert").filter({ hasText: /^Enter a case reference of 3 to 80/ }).waitFor();
    await ref.fill("Case.301");
    await page.keyboard.press("Escape");
    await button("Cancel").click();
    assert.equal(await ref.inputValue(), "Case.301");
    await commit("Request assignment", "request", "Case.301", 2);
    await open("first", reviewer, "Assignment requested");
    await dialog.getByText(/No review action is available/).waitFor();
    assert.ok(await button("Review decision").isDisabled());
    assert.equal(await dialog.getByRole("button", { name: /Assign reviewer/ }).count(), 0);
    await page.keyboard.press("Escape");
    await button("Done").click();
    await write(claimId, {
      reviewTask: { action: "assign", to: "approved" }, version: 3, reason: "Case.302",
    }, 403);
    await page.setViewportSize({ width: 768, height: 830 });
    await open("router", coordinator, "Assignment requested");
    assert.ok((await dialog.innerText()).includes("Case.301"));
    await evidence("assign");
    await commit("Assign reviewer", "assign", "Case.302", 3);
    await open("second", reviewer, "Assigned");
    await choose("Record vote");
    await reason.fill("Only for a vote");
    await choose("Request assignment");
    assert.equal(await ref.inputValue(), "");
    await commit("Request assignment", "request", "Case.303", 4);
    await open("router", coordinator, "Transfer requested");
    for (const value of ["Case.301", "Case.303"]) assert.ok((await dialog.innerText()).includes(value));
    await page.setViewportSize({ width: 320, height: 720 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await choose("Reassign reviewer");
    await ref.focus();
    assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1));
    await evidence("reassign");
    await commit("Reassign reviewer", "reassign", "Case.304", 5);
    await page.setViewportSize({ width: 1440, height: 930 });
    await open("first", reviewer, "Assigned");
    await commit("Record vote", "", "Old assignment", 6, 403);
    await open("second", reviewer, "Assigned");
    await commit("Record vote", "", "Evidence verified", 6);
    const completed = await read(claimId);
    assert.equal(completed.status, "approved");
    assert.equal(completed.version, 7);
    assert.ok(!completed.metadata.workflow.pending);
    assert.deepEqual(errors, []);
  });

for (const runtime of ["node", "go"])
  test(runtime + " Records guides independent review tasks through a partial and final vote", async (t) => {
    const { tab, assume, errors } = await claimConsole(t, runtime, {
      adjust(claim) {
        claim.behavior.workflowPolicy.guards[1].reviewers = [
          { permission: "review:legal", count: 1 },
          { permission: "review:audit", count: 1 },
        ];
      },
    });
    const grants = ["claim:read", "claim:changeStatus", "role:finance", "claims:approve", "workflow:human"];
    await assume("maker");
    const { read, write, page, records } = await tab();
    const seed = { quantity: 1, cost: "10.01", verified: true, signedRef: "sample-signature", evidence: "sample-proof" };
    const { claimId } = await write(null, seed, 201);
    const { claimId: draft } = await write(null, seed, 201);
    await write(claimId, { status: "submitted", version: 1 }, 200);
    const byName = (name) => page.getByRole("button", { name, exact: true }).last();
    const reason = page.getByLabel("Decision reason", { exact: true });
    const row = page.locator(".adm-table tbody tr").filter({ hasText: claimId });
    const loaded = async () => {
      await records();
      await row.waitFor();
      await row.getByRole("button", { name: "View record" }).click();
      await byName("Change status").click();
      const form = page.getByRole("dialog", { name: "Change status" });
      await form.waitFor();
      assert.equal(await reason.count(), 1, "Status changes must allow the required reason");
      assert.ok(await reason.evaluate((input) => input.required));
      assert.equal(await reason.inputValue(), "");
      const guidance = await form.innerText();
      for (const item of ["claims:approve", "finance", "sample-proof", "sample-signature", "review:legal", "review:audit"])
        assert.ok(guidance.includes(item), "Missing approval guidance for " + item);
    };
    const writes = [];
    page.on("request", (request) => {
      if (!request.url().endsWith("/admin") || request.method() !== "POST") return;
      const data = request.postDataJSON();
      if (data.confirmed && data.route?.endsWith("/status")) writes.push(data);
    });
    const review = async (text) => {
      await reason.fill(text);
      await byName("Review decision").click();
      const check = page.getByRole("dialog", { name: "Record one vote" });
      const summary = await check.innerText();
      for (const value of [claimId, "submitted", "approved", text])
        assert.ok(summary.includes(value), "Decision review must identify the target, change and reason");
      return check;
    };
    const submit = async (text, expected, version) => {
      const check = await review(text);
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith("/admin") && r.request().postDataJSON().confirmed),
        check.getByRole("button", { name: "Record vote" }).click(),
      ]);
      const receipt = await response.json();
      assert.equal(receipt.status, expected);
      const last = writes.at(-1);
      assert.ok(last.params.claimId === claimId);
      assert.deepEqual(last.body, { status: "approved", reason: text, version });
    };
    await assume("maker", [...grants, "review:legal"]);
    await loaded();
    await submit("First decision", 403, 2);
    await page.getByText(/^HTTP 403/).waitFor();
    assert.equal(await reason.inputValue(), "First decision");
    await byName("Cancel").click();
    await byName("Discard changes").click();
    await byName("Done").click();
    assert.equal((await read(claimId)).version, 2);
    await assume("first-reviewer", [...grants, "review:legal"]);
    await loaded();
    const evidence = process.env.KP_EVIDENCE;
    const snapshot = async (scene) => {
      if (evidence)
        await page.screenshot({ path: path.join(evidence, runtime + "-review-" + scene + ".png") });
    };
    await snapshot("decision");
    await reason.fill("Human review");
    await page.keyboard.press("Escape");
    await byName("Cancel").click();
    assert.equal(await reason.inputValue(), "Human review");
    await byName("Next status · approved").click();
    await page.getByRole("option", { name: "returned" }).click();
    assert.equal(await reason.inputValue(), "Human review");
    assert.ok(!(await reason.evaluate((input) => input.required)));
    await byName("Next status · returned").press("Enter");
    await page.getByRole("option", { name: "approved" }).press("Enter");
    const check = await review("Checked the reference");
    await check.getByRole("button", { name: "Cancel" }).click();
    assert.equal(writes.length, 1);
    assert.equal(await reason.inputValue(), "Checked the reference");
    await submit("First review complete", 200, 2);
    await page.getByText(/Vote recorded.*1 of 2/).waitFor();
    const pending = await read(claimId);
    assert.equal(pending.status, "submitted");
    assert.equal(pending.version, 3);
    assert.equal(pending.metadata.lastStatusReason, "First review complete");
    assert.equal(pending.metadata.workflow.pending.votes.length, 1);
    await assume("final-reviewer", [...grants, "review:audit"]);
    await records();
    await byName("Review tasks").click();
    await row.waitFor();
    assert.ok((await row.innerText()).includes("1 of 2"));
    assert.equal(await byName("Review tasks").getAttribute("aria-pressed"), "true");
    assert.ok(await byName("Review tasks").evaluate((btn) => btn === document.activeElement));
    assert.equal(await page.locator(".adm-table tbody tr").count(), 1, "A draft must not be a review task");
    await page.setViewportSize({ width: 768, height: 810 });
    await snapshot("queue");
    const layout = await row.evaluate((r) => {
      const filter = document.querySelector(".adm-task-filter");
      const open = r.querySelector('[aria-label="View record"]');
      const sibling = filter.parentElement.querySelector(":scope > .primary");
      return {
        peers: [...filter.children].map((btn) => [btn.offsetWidth, btn.offsetHeight]),
        sameHeight: !sibling || sibling.offsetTop !== filter.offsetTop || sibling.offsetHeight === filter.offsetHeight,
        viewHeight: open.offsetHeight,
      };
    });
    assert.deepEqual(layout.peers[0], layout.peers[1]);
    assert.ok(layout.sameHeight);
    assert.equal(layout.viewHeight, 44, "View record should fit without splitting at 768px");
    await row.getByRole("button", { name: "View record" }).press("Enter");
    await byName("Done").press("Escape");
    await byName("Done").waitFor({ state: "hidden" });
    assert.ok(await row.getByRole("button", { name: "View record" }).evaluate((btn) => btn === document.activeElement));
    await page.setViewportSize({ width: 320, height: 740 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await row.getByRole("button", { name: "View record" }).click();
    await byName("Change status").click();
    const change = page.getByRole("dialog", { name: "Change status" });
    assert.ok((await change.innerText()).includes("1 of 2"));
    assert.equal(await reason.inputValue(), "", "Never reuse the first reviewer's reason");
    assert.ok(await change.evaluate((d) => d.scrollWidth <= d.clientWidth + 1), "Decision must fit narrow screens");
    await snapshot("narrow");
    await submit("Second review complete", 200, 3);
    await page.getByText(/Status changed to approved/).waitFor();
    await page.getByText(/No review tasks/).waitFor();
    assert.ok(await byName("Record selection · Review tasks").evaluate((btn) => btn === document.activeElement),
      "A completed task must return focus to the filtered list");
    assert.equal(writes.length, 3);
    assert.ok(await page.evaluate(() => !JSON.stringify([sessionStorage, localStorage]).includes("Second review complete")));
    const completed = await read(claimId);
    assert.equal(completed.status, "approved");
    assert.equal(completed.version, 4);
    assert.ok(!completed.metadata.workflow.pending);
    assert.equal(completed.metadata.lastStatusReason, "Second review complete");
    assert.equal((await read(draft)).version, 1);

    // The next claim is returned for changes. Loss of the actual reply
    // must not allow a second decision on the same work item.
    await page.setViewportSize({ width: 1120, height: 800 });
    await assume("maker");
    await write(draft, { status: "submitted", version: 1 }, 200);
    await assume("first-reviewer", [...grants, "review:legal"]);
    await write(draft, { status: "approved", reason: "Checked", version: 2 }, 200);
    await assume("final-reviewer", [...grants, "review:audit"]);
    await records();
    await byName("Review tasks").click();
    const openTask = page.locator(".adm-table tbody tr").filter({ hasText: draft });
    assert.equal(await openTask.getByRole("button", { name: "Edit record" }).count(), 0);
    await openTask.getByRole("button", { name: "View record" }).click();
    for (const name of ["Delete permanently", "Archive record"]) assert.equal(await byName(name).count(), 0);
    await byName("Change status").click();
    await byName("Next status · approved").click();
    await page.getByRole("option", { name: "returned" }).click();
    await reason.fill("Return for a corrected document");
    await byName("Review decision").click();
    const returning = page.getByRole("dialog", { name: "Change one record" });
    assert.ok((await returning.innerText()).includes("ends the open review"));
    let attempts = 0;
    const loseReply = async (route) => {
      const input = route.request().postDataJSON();
      if (!input.confirmed || !input.route.endsWith("/status")) return route.continue();
      attempts++;
      await route.fetch();
      return route.abort("failed");
    };
    await page.route("**/admin", loseReply);
    await returning.getByRole("button", { name: "Apply status" }).click();
    await byName("Check status").waitFor();
    await page.reload();
    await byName("Check status").click();
    await byName("Refresh results").click();
    await page.getByText(/No review tasks/).waitFor();
    assert.equal(attempts, 1);
    await page.unroute("**/admin", loseReply);
    const returned = await read(draft);
    assert.equal(returned.status, "returned");
    assert.equal(returned.version, 4);
    assert.ok(!returned.metadata.workflow.pending);
    assert.equal(returned.metadata.lastStatusReason, "Return for a corrected document");
    assert.deepEqual(errors, []);
  });

for (const runtime of ["node", "go"])
  test(runtime + " Studio reports a per-user request limit without denying the next user", async (t) => {
    const { tab, assume, errors } = await claimConsole(t, runtime, { traffic: { perUser: 1 } });
    await assume("operator-one", ["claim:read"]);
    const { get } = await tab();
    assert.deepEqual((await get()).data, []);
    const denied = await get(null, 429);
    assert.equal(denied.error.code, "RATE_LIMITED");
    await assume("operator-two", ["claim:read"]);
    assert.deepEqual((await get()).data, []);
    assert.deepEqual(errors, []);
  });

// Assignment is a project policy, not a global default. Both fixtures scope
// the child by its immutable generated parent link and a signed actor claim.
function scopedNotes(runtime, root, run) {
  const actor = { assignedClaim: { type: "string" } };
  if (runtime === "go") {
    const file = path.join(root, "kimepop.json");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), actor }));
  } else {
    fs.writeFileSync(
      path.join(root, "kimepop.config.js"),
      "module.exports = " + JSON.stringify({ actor }) + ";\n",
    );
  }
  run("add-sub-module", "claim", "note", "-f", "message:string!");
  if (runtime === "go") {
    const file = path.join(root, "internal/modules/claim/note/note.spec.json");
    const spec = JSON.parse(fs.readFileSync(file));
    spec.accessRules = [
      { name: "assigned", effect: "allow", actions: ["create", "find"], match: { claim: "assignedClaim" } },
    ];
    fs.writeFileSync(file, JSON.stringify(spec));
  } else {
    const file = path.join(root, "src/modules/claim/note/policies/note.policy.js");
    const source = fs.readFileSync(file, "utf8");
    const authored = source.replace(
      /return true; \/\/ kimepop:policy-stub.*/,
      "return Boolean(actor?.assignedClaim && note.claim === actor.assignedClaim);",
    );
    assert.notEqual(source, authored);
    fs.writeFileSync(file, authored);
  }
  run("generate");
}

for (const runtime of ["node", "go"])
  test(runtime + " Studio rejects a duplicate business key and scopes nested reads by parent", async (t) => {
    const { field } = await import("../../gui/web/design.mjs");
    const { assume, tab, grantsFor, errors } = await claimConsole(t, runtime, {
      adjust(claim) {
        delete claim.behavior;
        claim.statuses = [];
        claim.fields = [{ ...field("requestKey", "string", true), options: { unique: true } }];
      },
      prepare: (root, run) => scopedNotes(runtime, root, run),
    });
    await assume("submitter", ["claim:read", "claim:create"]);
    const parent = await tab();
    const body = { requestKey: "request-one" };
    const { claimId: first } = await parent.write(null, body, 201);
    assert.ok(first);
    // This is a second, independently reviewed business operation. It is
    // separate from an unknown response and never reuses a console receipt.
    await parent.write(null, body, 409);
    const stored = await parent.get();
    assert.deepEqual(
      stored.data.map((row) => row.claimId),
      [first],
    );
    assert.equal(stored.data[0].requestKey, body.requestKey);
    assert.equal(stored.meta.total, 1);
    const { claimId: second } = await parent.write(null, { requestKey: "request-two" }, 201);
    assert.ok(second && second !== first);

    const collection = "/api/v1/claims/notes";
    const grants = await grantsFor(
      "POST " + collection,
      "GET " + collection,
      "GET " + collection + "/{noteId}",
    );
    const child = await tab("claim/note", collection, "noteId");
    const assign = (assignedClaim) => assume("reviewer", grants, { assignedClaim });
    const create = async (claim, message) => {
      await assign(claim);
      const { noteId } = await child.write(null, { claim, message }, 201);
      assert.ok(noteId);
      const record = await child.read(noteId);
      assert.equal(record.claim, claim);
      assert.equal(record.message, message);
      return noteId;
    };
    const left = await create(first, "first note");
    const right = await create(second, "second note");
    for (const [claim, visible, hidden] of [
      [first, left, right],
      [second, right, left],
    ]) {
      await assign(claim);
      const denied = await child.get(hidden, 403);
      assert.ok(!JSON.stringify(denied).includes(hidden), "The denied response returned the other note ID");
      const list = await child.get();
      assert.deepEqual(
        list.data.map((row) => row.noteId),
        [visible],
      );
      assert.equal(list.meta.total, 1);
    }
    assert.deepEqual(errors, []);
  });

for (const runtime of ["node", "go"])
  test(
    runtime + " Studio checks evidence, independent approval, transitions and competing edits",
    async (t) => {
      const { tab, assume, errors } = await claimConsole(t, runtime);
      await assume("maker");
      const { read, write, review, page } = await tab();
      const seed = {
        quantity: 1,
        cost: "10.01",
        verified: false,
        signedRef: "sample-signature",
        expires: "2000-01-01",
      };
      const { claimId: id } = await write(null, seed, 201);
      assert.ok(id);
      async function verify(status, version) {
        const record = await read(id);
        assert.equal(record.status, status);
        assert.equal(record.version, version);
        return record;
      }
      const transition = (status, version, expected) =>
        write(id, { status, reason: "checked", version }, expected);
      await transition("submitted", 1, 422);
      assert.ok(!(await verify("draft", 1)).evidence);
      await write(id, { evidence: "sample-evidence", version: 1 }, 200);
      await transition("submitted", 2, 200);
      assert.equal((await verify("submitted", 3)).evidence, "sample-evidence");

      // The reviewer has the right role and permission. Only the expired date
      // prevents approval. Renew it without bypassing the guard via verified.
      await assume("reviewer");
      await transition("approved", 3, 422);
      const expired = await verify("submitted", 3);
      assert.equal(expired.expires, "2000-01-01");
      assert.equal(expired.verified, false);
      await assume("maker");
      await write(id, { expires: "2099-01-01", version: 3 }, 200);
      await transition("approved", 4, 403);
      const renewed = await verify("submitted", 4);
      assert.equal(renewed.expires, "2099-01-01");
      assert.equal(renewed.verified, false);
      await assume("reviewer");
      await transition("approved", 4, 200);
      await verify("approved", 5);
      await transition("submitted", 5, 422);
      await verify("approved", 5);

      // Prepare two reviewed edits while the same version is current. Release
      // both requests at the same barrier, forwarding them without substitution.
      const { claimId: other } = await write(null, seed, 201);
      const sibling = await tab();
      const changes = [
        { quantity: 2, version: 1 },
        { quantity: 3, version: 1 },
      ];
      const first = await review(other, changes[0]);
      const second = await sibling.review(other, changes[1]);
      let release,
        arrived = 0;
      const ready = new Promise((resolve) => {
        release = resolve;
      });
      for (const p of [page, sibling.page]) {
        await p.route("**/admin", async (route) => {
          const body = route.request().postDataJSON();
          if (body.action === "call" && body.confirmed && body.route?.startsWith("PATCH ")) {
            if (++arrived === 2) release();
            await ready;
          }
          await route.continue();
        });
      }
      let attempts;
      try {
        attempts = await Promise.all([first(), second()]);
      } finally {
        release();
      }
      assert.equal(arrived, 2);
      assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 409]);
      const winner = attempts.findIndex((r) => r.status === 200);
      const loser = attempts[1 - winner];
      t.diagnostic("Conflict rejected by the " + loser.source);
      const stored = await read(other);
      assert.equal(stored.version, 2);
      assert.equal(stored.quantity, changes[winner].quantity);
      assert.deepEqual(errors, []);
    },
  );
