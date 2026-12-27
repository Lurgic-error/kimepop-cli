const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { browserType } = require("./fixture-engine.cjs");
const setup = require("../workspace-fixture.cjs");
const marker = "private-criteria-marker";
function requirement(id, operation, saved = "") {
  return { id, service: "catalog", module: "product", workflow: "", rule: "", operation,
    test: saved, owner: marker, criteria: "Keep these instructions local. " + marker };
}
async function fixture(t, runtime) {
  const previous = process.env;
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-diagnostic-")));
  const env = require("../../scripts/verify-gui.cjs").testEnvironment(previous, home);
  if (previous.CFFIXED_USER_HOME) env.CFFIXED_USER_HOME = previous.CFFIXED_USER_HOME;
  process.env = { ...env, KIMEPOP_GUI_HOME: home, GOPROXY: "off" };
  if (runtime === "go") process.env.KIMEPOP_GO = previous.KIMEPOP_GUI_TEST_GO;
  t.after(() => {
    process.env = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const app = await setup(t, runtime);
  const session = await app.pick();
  const workspace = (route, fields = {}) => app.request(route, fields, 200, session);
  const service = fs.realpathSync(path.join(app.root, "services/catalog"));
  const initial = await workspace("/project");
  const { session: child } = await workspace("/service", { name: "catalog", revision: initial.revision });
  const member = (route, fields = {}) => app.request(route, fields, 200, child);
  async function record() {
    const values = { DB_DRIVER: "sqlite", DATABASE_URL: path.join(service, "app.db"),
      JWT_SECRET: randomBytes(32).toString("hex"), AUTH_MODE: "jwt", NODE_ENV: "test",
      APP_ENV: "development", LOG_LEVEL: "silent" };
    fs.writeFileSync(path.join(service, ".env"), Object.entries(values).map(([k,v]) => k + "=" + v).join("\n"), { mode: 0o600 });
    const options = { cwd: service, env: { ...env, ...values }, timeout: 120000, stdio: "ignore" };
    if (runtime === "go") {
      for (const args of [["create", "base"], ["apply"]])
        execFileSync(process.env.KIMEPOP_GO, ["migrate", ...args], options);
    } else execFileSync(process.execPath, ["src/db.js", "migrate"], options);
    const { revision } = await member("/project");
    const manage = async (action) => {
      const id = randomUUID();
      await member("/operations", { action, revision, id, confirmed: true });
      const deadline = performance.now() + 120000;
      while (performance.now() < deadline) {
        const current = (await member("/operations", { action: "status" })).runs.find((r) => r.id === id);
        if (current?.finished) { assert.equal(current.status, "Passed"); return; }
        await delay(100);
      }
      assert.fail("Managed SQLite service did not confirm " + action);
    };
    await manage("start");
    try {
      const { archiveScope } = await member("/admin", { action: "describe" });
      const studio = (operation, fields = {}) =>
        member("/admin", { action: "studio", operation, revision, archiveScope, ...fields });
      const collection = "Readiness";
      const route = "GET /api/v1/products";
      const original = await studio("library");
      const saved = await studio("save", { id: randomUUID(), confirmed: true, version: original.version,
        request: { collection, name: "Anonymous access", route, profile: "anonymous",
          expect: { kind: "denied", status: 401 } } });
      const done = await studio("run", { id: randomUUID(), confirmed: true, collection, version: saved.version });
      const run = done.history[0];
      assert.equal(run.results[0].status, 401);
      assert.equal(run.results[0].passed, true);
      return { route, test: done.requests[0].id, runId: run.id, revision };
    } finally {
      await manage("stop");
    }
  }
  async function show(rows) {
    const { revision } = await workspace("/project");
    const { architecture } = await workspace("/architecture", { revision });
    architecture.requirements = rows;
    const plan = await workspace("/review", { revision, task: "workspace", design: { operation: "architecture", architecture } });
    await workspace("/apply", { id: plan.id });
    const persisted = JSON.parse(fs.readFileSync(path.join(app.root, "project.kimepop.json"), "utf8"));
    assert.deepEqual(persisted.requirements.map((r) => r.id), rows.map((r) => r.id));
    const browser = await browserType.launch({ env });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 860 },
      colorScheme: "light", reducedMotion: "reduce" });
    if (previous.KP_AXE) await page.addInitScript({ path: previous.KP_AXE });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.name));
    t.after(() => assert.deepEqual(errors, []));
    page.setDefaultTimeout(10000);
    const button = (name, parent = page) => parent.getByRole("button", { name, exact: true }).first();
    const dialog = page.getByRole("dialog", { name: "Evidence review" });
    const shot = async (label, axe = false) => {
      if (previous.KP_EVIDENCE) await page.screenshot({ path: path.join(previous.KP_EVIDENCE, runtime + "-" + label + ".png") });
      if (axe && previous.KP_AXE) {
        const issues = await dialog.evaluate(async (root) => {
          const result = await window.axe.run(root, {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          });
          return result.violations.map((v) => v.id);
        });
        assert.deepEqual(issues, [], label);
      }
    };
    const download = async (kind) => {
      const pending = page.waitForEvent("download");
      await button("Download " + kind, dialog).click();
      const file = await pending;
      assert.equal(await file.failure(), null);
      const data = fs.readFileSync(await file.path(), "utf8");
      assert.ok(!data.includes(marker));
      return kind === "JSON" ? JSON.parse(data) : data;
    };
    await page.goto(app.origin + "/?view=workspace&map=architecture&catalogue=requirements&projectId=" +
      architecture.project.id + "#project=" + session);
    const search = page.getByRole("searchbox", { name: "Find requirements" });
    await search.waitFor();
    await shot(await button("Review evidence").count() ? "requirements" : "requirements-before");
    assert.equal(await button("Review evidence").count(), 1, "Review from the filtered requirements list");
    return { page, dialog, search, button, download, shot };
  }
  return { record, show, member, workspace, session, app, child };
}

for (const runtime of ["node", "go"]) test(runtime+" local requirement acceptance is explicit, scoped to a saved run and reversible", {
  timeout: 480000, skip: process.env.KP_OPERATIONS_LIVE!=="1" || (runtime==="go"&&!process.env.KIMEPOP_GUI_TEST_GO),
}, async t=>{
  const {record,show,member,workspace,session,app,child}=await fixture(t,runtime);
  const result=await record();
  const {page,button,shot}=await show([
    {...requirement("LOCAL-1",result.route,result.test),criteria:"Anonymous access must be denied. Check the permission list."},
    {...requirement("LOCAL-2",result.route,result.test),criteria:"Independently review access rules."},
    requirement("UNTESTED","list")
  ]);
  const view=await workspace("/project");
  const {archiveScope}=await member("/admin",{action:"describe"});
  const query={action:"studio",operation:"requirement-review",verb:"list",archiveScope,
    revision:result.revision,workspaceRevision:view.revision,parent:session,service:"catalog"};
  const request=(payload,code=422)=>app.request("/admin",{...query,...payload},code,child);
  const evidence=await request({},200);
  assert.deepEqual(evidence.rows.map(r=>r.id),["LOCAL-1","LOCAL-2"]);
  assert.ok(evidence.rows.every(r=>!r.decision&&r.run===result.runId));
  assert.notEqual(evidence.rows[0].version,evidence.rows[1].version);
  assert.ok(!JSON.stringify(evidence).includes(marker));
  for (const bad of [{parent:randomUUID()},{service:"unrelated"},{archiveScope:"changed"},
    {workspaceRevision:"a".repeat(64)},{verdict:"Met"}]) await request(bad);
  const operation={verb:"record",confirmed:true,requirement:"LOCAL-1",id:randomUUID(),
    version:evidence.rows[0].version,basis:"inspection"};
  for(const bad of [{confirmed:false},{basis:"Met"},{requirement:"LOCAL-2"},{requirement:"UNTESTED"},
    {version:"b".repeat(64)},{basis:"withdraw"},{reason:"arbitrary text"}]) await request({...operation,...bad});
  const report=async()=>{
    assert.equal(new URL(page.url()).searchParams.get("catalogue"), "documentation");
    await button("Prepare report").click({timeout:45000});
    await page.getByText("Report ready",{exact:true}).waitFor({timeout:45000});
  };
  const download=async type=>{
    const file=page.waitForEvent("download");
    await button("Download "+type).click();
    return fs.readFileSync(await (await file).path(),"utf8");
  };
  const read=async()=>JSON.parse(await download("JSON"));
  // Use the saved collection for this service and module. No request is run or
  // evidence linked until the user deliberately saves the changed requirement.
  await button("Edit UNTESTED").click();
  const editor = page.getByRole("dialog", { name: "Edit UNTESTED" });
  await button("Load API tests", editor).press("Enter");
  await button("API Studio test · No linked test", editor).press("Enter");
  await page.getByRole("option", { name: "Readiness / Anonymous access", exact: true }).click();
  await button("Unlink test", editor).waitFor();
  await button("Cancel", editor).click();
  await button("Discard changes").click();
  await editor.waitFor({ state: "hidden" });
  await button("Documentation").click();
  await report();
  const first=await read();
  assert.deepEqual(first.rows.map(row=>row.verdict),["Partially met","Partially met","Not verified"]);
  const item=page.locator('[data-requirement="LOCAL-1"]');
  const collapse=item.locator("summary").filter({hasText:"Test evidence"});
  await collapse.press("Enter");
  assert.ok((await item.innerText()).includes(result.runId));
  assert.ok((await item.innerText()).includes(result.test));
  await collapse.press("Enter");
  const trigger=button("Review acceptance for LOCAL-1");
  assert.equal(await trigger.count(),1);
  assert.equal(await button("Review acceptance for UNTESTED").count(),0);
  await trigger.press("Enter");
  const dialog=page.getByRole("dialog",{name:"Review LOCAL-1"});
  await dialog.getByText("Anonymous access must be denied. Check the permission list.").waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await trigger.evaluate(b=>document.activeElement===b));
  await trigger.press("Enter");
  await button("Cancel",dialog).click();
  await dialog.waitFor({state:"hidden"});
  await trigger.click();
  const accept=button("Record acceptance",dialog);
  assert.ok(await accept.isDisabled());
  const picker=dialog.getByRole("button",{name:/^Verification method · /});
  const manual=dialog.getByRole("option",{name:"Manual test",exact:true});
  await picker.click();
  await page.keyboard.press("ArrowDown");
  await manual.and(page.locator(":focus")).waitFor();
  assert.equal(await manual.getAttribute("aria-selected"),"false");
  await page.keyboard.press("Escape");
  await picker.and(page.locator(":focus")).waitFor();
  assert.equal(await picker.getAttribute("aria-expanded"),"false");
  await picker.press("Enter");
  await manual.click();
  assert.equal(await picker.getAttribute("aria-label"),"Verification method · Manual test");
  const choice=dialog.getByRole("checkbox");
  await choice.check();
  await page.keyboard.press("Escape");
  const guard=page.getByRole("dialog",{name:"Discard changes?"});
  await button("Keep editing",guard).click();
  assert.ok(await choice.isChecked());
  for (const [width,height,size,colorScheme] of [[1440,920,1,"light"],[768,844,1,"dark"],[320,660,2,"dark"]]) {
    await page.setViewportSize({width,height});
    await page.emulateMedia({colorScheme,reducedMotion:"reduce"});
    await page.evaluate(size=>document.documentElement.style.fontSize=size*100+"%",size);
    await accept.scrollIntoViewIfNeeded();
    assert.ok(await dialog.evaluate(n=>n.scrollWidth<=n.clientWidth+1&&[...n.querySelectorAll(".body,footer")].every(b=>b.scrollWidth<=b.clientWidth+1)));
    await shot("acceptance-"+width);
    if(width===320){
      await picker.click();
      await manual.waitFor();
      assert.equal(await manual.getAttribute("aria-selected"),"true");
      const box=await manual.boundingBox();
      assert.ok(box.x>=0&&box.x+box.width<=width+1&&box.y>=0&&box.y+box.height<=height+1);
      await shot("acceptance-method");
      await page.keyboard.press("Escape");
      await picker.and(page.locator(":focus")).waitFor();
    }
  }
  // A confirmed rejection must not discard the user's checked state.
  await page.route("**/admin",async route=>{
    if(route.request().postDataJSON()?.verb!=="record")return route.continue();
    return route.fulfill({status:422,contentType:"text/plain",body:"Reload the current source."});
  });
  await accept.click();
  await dialog.getByText(/Review was not saved\. Reload the current source/).waitFor({timeout:30000});
  assert.ok(await choice.isChecked());
  assert.equal(await accept.isEnabled(),true);
  await page.unroute("**/admin");
  let commits=0, submitted, lookups=0;
  await page.route("**/admin",async route=>{
    const data=route.request().postDataJSON();
    if(data?.operation==="requirement-review"&&data.verb==="status"){
      assert.equal(data.id,submitted);
      if(++lookups===1)return route.abort("connectionfailed");
    }
    if(data?.operation==="requirement-review"&&data.verb==="record") {
      commits++;
      submitted=data.id;
      const reply=await route.fetch();
      assert.equal(reply.status(),200);
      return route.abort("connectionfailed");
    }
    await route.continue();
  });
  await accept.click();
  await button("Check status",dialog).waitFor({timeout:30000});
  await shot("acceptance-unknown");
  assert.equal(commits,1);
  await button("Check status",dialog).press("Enter");
  await dialog.getByText(/Outcome unknown/).waitFor({timeout:30000});
  assert.ok(await button("Check status",dialog).isEnabled());
  assert.equal(lookups,1);
  assert.equal(commits,1);
  await page.reload();
  await page.getByRole("heading",{name:"Project report",exact:true}).waitFor({timeout:45000});
  await report();
  await button("Check status for LOCAL-1").click();
  await page.getByText("Acceptance recorded for LOCAL-1.",{exact:true}).first().waitFor({timeout:30000});
  const accepted=await read();
  assert.deepEqual(accepted.rows.map(row=>row.verdict),["Met","Partially met","Not verified"]);
  assert.equal(accepted.rows[0].review.id,submitted);
  assert.equal(accepted.rows[0].review.basis,"execution");
  assert.equal(accepted.rows[0].runId,result.runId);
  assert.equal(lookups,2);
  assert.equal(commits,1);
  await item.locator("summary").filter({hasText:"Local review"}).click();
  assert.ok((await item.innerText()).includes(submitted));
  for(const type of ["HTML","Markdown","CSV"]) assert.ok((await download(type)).includes(submitted));
  assert.ok(!JSON.stringify(accepted).includes(evidence.rows[0].version));
  await request(operation);
  const current=(await request({},200)).rows[0];
  assert.equal(current.decision.id,submitted);
  assert.notEqual(current.version,evidence.rows[0].version);
  await page.unroute("**/admin");
  await button("Withdraw acceptance for LOCAL-1").click();
  const withdrawal=page.getByRole("dialog",{name:"Withdraw acceptance for LOCAL-1?"});
  await button("Withdraw acceptance",withdrawal).click();
  await page.getByText("Acceptance withdrawn for LOCAL-1.",{exact:true}).first().waitFor({timeout:30000});
  assert.equal((await read()).rows[0].verdict,"Partially met");
  const withdrawn=(await request({},200)).rows[0];
  assert.equal(withdrawn.decision.basis,"withdraw");
  await request({...operation,version:current.version});
  await request({...operation,version:withdrawn.version,id:submitted});
  await request({verb:"status",requirement:"LOCAL-2",id:submitted});
  const old=await request({verb:"status",requirement:"LOCAL-1",id:submitted},200);
  assert.equal(old.current,false);
  assert.equal(old.decision.id,submitted);
  const other=await request({verb:"status",requirement:"LOCAL-1",id:randomUUID()},200);
  assert.deepEqual(other,{state:"unconfirmed",current:false,decision:null});
  // Concurrent member requests can lose either at the host's busy guard
  // (409) or at the revision guard after the other commit (422).
  const attempts=[randomUUID(),randomUUID()];
  const replies=await Promise.all(attempts.map(id=>app.post("/admin",{
    ...query,...operation,id,version:withdrawn.version,basis:"execution",
  },child)));
  const codes=replies.map(reply=>reply.status).sort();
  assert.equal(codes[0],200);
  assert.ok(codes[1]===409||codes[1]===422);
  for(const [index,id] of attempts.entries()){
    await replies[index].text();
    const status=await request({verb:"status",requirement:"LOCAL-1",id},200);
    assert.equal(status.current,replies[index].status===200);
    assert.equal(status.decision?.basis,status.current?"execution":undefined);
  }
  await request({...operation,id:randomUUID(),version:withdrawn.version,basis:"execution"});
  const {architecture}=await workspace("/architecture",{revision:view.revision});
  architecture.requirements[0].criteria="Now check the updated contract and the permission list.";
  const plan=await workspace("/review",{revision:view.revision,task:"workspace",design:{operation:"architecture",architecture}});
  await workspace("/apply",{id:plan.id});
  const changed=await workspace("/project");
  assert.notEqual(changed.revision,view.revision);
  await request({});
  const next=await request({workspaceRevision:changed.revision},200);
  assert.equal(next.rows[0].decision,null,"a review can never follow changed criteria");
  assert.notEqual(next.rows[0].version,withdrawn.version);
});

test("saved evidence exports match the original filtered IDs in partial and all-valid reviews", {
  timeout: 85000, skip: process.env.KP_OPERATIONS_LIVE !== "1",
}, async (t) => {
  const { record, show } = await fixture(t, "node");
  const { test: saved, route, runId, revision } = await record();
  const { page, dialog, search, button, shot, download } = await show([
    requirement("OLD-OUTSIDE", "list"), requirement("PLAN-OK", route, saved),
    requirement("PLAN-NONE", "list"), requirement("PLAN-MISSING", route, randomUUID()),
  ]);
  await search.fill("PLAN-");
  const review = button("Review evidence");
  await review.press("Enter");
  await dialog.getByText("Missing test", { exact: true }).waitFor();
  await shot("partial", true);
  const gaps = await download("JSON");
  assert.equal(gaps.scope, "gaps");
  assert.deepEqual(gaps.rows.map((r) => r.id), ["PLAN-NONE", "PLAN-MISSING"]);
  assert.deepEqual(gaps.counts, { requirements: 4, reviewed: 3, responses: 1, gaps: 2, exported: 2 });
  const ids = (csv) => csv.trim().split(/\r?\n/).slice(1).map((line) => line.split('"')[1]);
  assert.deepEqual(ids(await download("CSV")), ["PLAN-NONE", "PLAN-MISSING"]);
  await page.setViewportSize({ width: 480, height: 820 });
  await button("Evidence rows · Gaps", dialog).press("Enter");
  await page.getByRole("option", { name: "All", exact: true }).press("Enter");
  await button("Evidence rows · All", dialog).waitFor();
  await page.setViewportSize({ width: 1440, height: 860 });
  assert.equal(await button("All", dialog).getAttribute("aria-pressed"), "true");
  const full = await download("JSON");
  assert.equal(full.id, gaps.id);
  assert.deepEqual(full.rows.map((r) => r.id), ["PLAN-OK", "PLAN-NONE", "PLAN-MISSING"]);
  assert.equal(full.rows[0].runId, runId);
  assert.equal(full.rows[0].test, saved);
  assert.equal(full.rows[0].source, revision);
  assert.equal(full.rows[0].status, 401);
  assert.equal(full.rows[0].assertion, "Met");
  const response = dialog.getByRole("article", { name: "PLAN-OK" });
  await response.getByText("Evidence IDs", { exact: true }).press("Enter");
  assert.ok((await response.innerText()).includes(runId));
  assert.ok((await response.innerText()).includes(saved));
  await button("Gaps", dialog).click();
  assert.equal(await response.count(), 0);
  assert.deepEqual((await download("JSON")).rows, gaps.rows);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await search.inputValue(), "PLAN-");
  assert.ok(await review.evaluate((el) => document.activeElement === el));
  await search.fill("PLAN-OK");
  await review.click();
  await dialog.getByText("No evidence gaps", { exact: true }).waitFor();
  const valid = await download("JSON");
  assert.equal(valid.counts.gaps, 0);
  assert.equal(valid.scope, "all");
  assert.deepEqual(valid.rows.map((r) => r.id), ["PLAN-OK"]);
  assert.deepEqual(ids(await download("CSV")), ["PLAN-OK"]);
  await shot("current", true);
  await page.keyboard.press("Escape");
  await button("Documentation").click();
  await button("Prepare report").click();
  await page.getByText(/linked test is missing/i).first().waitFor();
  assert.equal(await button("Download HTML").count(), 0);
  await button("Review evidence").click();
  assert.deepEqual((await download("JSON")).rows.map((r) => r.id), ["OLD-OUTSIDE", "PLAN-NONE", "PLAN-MISSING"]);
  await page.keyboard.press("Escape");
  await button("Review requirements").press("Enter");
  await search.waitFor();
  assert.equal(new URL(page.url()).searchParams.get("catalogue"), "requirements");
});

test("a long evidence review keeps every selected requirement across page boundaries", {
  timeout: 85000,
}, async (t) => {
  const { show } = await fixture(t, "node");
  const rows = Array.from({ length: 53 }, (_, i) => requirement("SET-" + (i + 100), "list"));
  rows[0] = requirement("SET-100", "GET /api/v1/products", randomUUID());
  const { page, dialog, search, button, download } = await show([requirement("OUTSIDE", "list"), ...rows]);
  let reads = 0;
  await page.route("**/admin", async (route) => {
    if (route.request().postDataJSON()?.operation === "evidence" && ++reads === 1) {
      return route.fulfill({ status: 503, contentType: "text/plain", body: marker });
    }
    return route.continue();
  });
  await search.fill("SET-");
  await button("Review evidence").click();
  await dialog.getByText("Lookup unavailable", { exact: true }).waitFor();
  assert.ok(!(await dialog.innerText()).includes(marker));
  assert.equal(reads, 1);
  await button("Retry lookup", dialog).click();
  await dialog.getByText("Missing test", { exact: true }).waitFor();
  assert.equal(reads, 2);
  assert.equal(await button("Retry lookup", dialog).count(), 0);
  const more = button("Show more evidence", dialog);
  await more.waitFor();
  const articles = dialog.getByRole("article");
  assert.equal(await articles.count(), 50);
  await more.press("Enter");
  assert.equal(await articles.count(), rows.length);
  assert.ok(await articles.nth(50).evaluate((row) => row === document.activeElement));
  assert.equal(await more.count(), 0);
  const review = await download("JSON");
  assert.deepEqual(review.rows.map((row) => row.id), rows.map((row) => row.id));
});

test("Go evidence lookup preserves its initial search during hide, retries authorization and cancels late reads", {
  timeout: 85000, skip: !process.env.KIMEPOP_GUI_TEST_GO,
}, async (t) => {
  const { show } = await fixture(t, "go");
  const { page, dialog, search, button, download, shot } = await show([
    requirement("LOOKUP-ONE", "GET /api/v1/products", randomUUID()),
    requirement("LOOKUP-TWO", "list"), requirement("OTHER", "list"),
  ]);
  const waiting = [];
  const requests = [];
  const downloads = [];
  page.on("download", (file) => downloads.push(file.suggestedFilename()));
  await page.route("**/admin", async (route) => {
    const payload = route.request().postDataJSON();
    if (payload?.operation !== "evidence") return route.continue();
    requests.push(payload.operation);
    const handler = waiting.shift();
    if (handler) return handler(route);
    return route.continue();
  });
  function hold() {
    let start, release;
    const ready = new Promise((resolve) => { start = resolve; });
    const next = new Promise((resolve) => { release = resolve; });
    waiting.push(async (route) => { start(); await next; await route.continue(); });
    return { ready, release };
  }
  const first = hold();
  await search.fill("LOOKUP");
  await button("Review evidence").press("Enter");
  await first.ready;
  await button("Hide review", dialog).click();
  await search.fill("OTHER");
  await button("Show evidence review").press("Enter");
  first.release();
  await dialog.getByText("Missing test", { exact: true }).waitFor();
  const frozen = await download("JSON");
  assert.equal(frozen.counts.reviewed, 2);
  assert.deepEqual(frozen.rows.map((row) => row.id), ["LOOKUP-ONE", "LOOKUP-TWO"]);
  for (const [width, colorScheme, forcedColors] of [[768, "light", "active"], [320, "dark", "none"]]) {
    await page.setViewportSize({ width, height: 750 });
    await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
    await page.evaluate((w) => document.documentElement.style.fontSize = w === 320 ? "200%" : "100%", width);
    await shot("evidence-" + width, width === 320);
    if (width === 320) {
      assert.ok(await button("Download CSV", dialog).evaluate((el) =>
        el.getBoundingClientRect().top < window.innerHeight), "The first download is visible at enlarged text");
    }
    assert.ok(await dialog.evaluate((root) =>
      [root, ...root.querySelectorAll(".body,.link-group,button,footer,.catalogue-choices")]
        .every((el) => !el.clientWidth || el.scrollWidth <= el.clientWidth + 1)), "Drawer fits at " + width);
    assert.ok(await dialog.evaluate((root) => {
      const buttons = Array.from(root.querySelectorAll("button")).map((el) => el.getBoundingClientRect());
      return buttons.every((left) => buttons.every((right) => left.top !== right.top || left.height === right.height));
    }));
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await search.inputValue(), "OTHER");
  await page.evaluate(() => document.documentElement.style.fontSize = "100%");
  await page.setViewportSize({ width: 1190, height: 810 });
  await search.fill("LOOKUP-ONE");
  waiting.push((route) => route.fulfill({ status: 403, body: marker }));
  await button("Review evidence").click();
  await dialog.getByText("Review unavailable", { exact: true }).waitFor();
  assert.equal(await button("Download JSON", dialog).count(), 0);
  assert.ok(!(await dialog.innerText()).includes(marker));
  await button("Retry lookup", dialog).click();
  await dialog.getByText("Missing test", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  const cancelled = hold();
  await button("Review evidence").click();
  await cancelled.ready;
  await button("Cancel review", dialog).press("Enter");
  const returned = page.waitForResponse((res) =>
    res.url().endsWith("/admin") && res.request().postDataJSON()?.operation === "evidence");
  cancelled.release();
  await returned;
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await button("Download JSON").count(), 0);
  assert.equal(await button("Review evidence").count(), 1);
  assert.equal(downloads.length, 1);
  assert.equal(requests.length, 4);
  const empty = hold();
  await button("Review evidence").press("Enter");
  await empty.ready;
  await button("Hide review", dialog).click();
  await search.fill("nothing-matches");
  await button("Show evidence review").click();
  empty.release();
  await dialog.getByText("Missing test", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await button("Review evidence").isDisabled(), true);
  assert.ok(await search.evaluate((el) => document.activeElement === el), "Focus returns to the empty search");
});
