// PostgreSQL fixture only. Take a lock on the disposable service's record
// table so a real worker can be interrupted deterministically after claim.
const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  net = require("node:net");
const { once } = require("node:events"),
  { setTimeout: delay } = require("node:timers/promises");
const { execFileSync, spawn } = require("node:child_process");

test(
  "saved local schedule recovers a lost PostgreSQL worker and never revives a cancellation",
  { timeout: 540000 },
  async (t) => {
    let client, service;
    t.after(async () => {
      if (client) await client.end();
      if (service && service.exitCode === null && service.signalCode === null) {
        const stopped = once(service, "exit");
        service.kill();
        await stopped;
      }
    });
    const db = await require("../../tests/fixtures/private-postgres.cjs")(t);
    await db.sql("CREATE DATABASE kp_work");
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-work-check-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const { pilot } = await import("../../examples/regulatory/design.mjs");
    const m = pilot().modules[0];
    delete m.behavior.release.delegation;
    delete m.behavior.schedule;
    const d = {
      version: 1,
      name: "schedule-lab",
      runtime: "go",
      database: "postgres",
      nodeDatabase: "sqlite",
      enterprise: false,
      modules: [m],
    };
    const host = await require("../../gui/server")({ port: "0", chooseFolder: null });
    t.after(() => host.close());
    const origin = "http://127.0.0.1:" + host.address().port;
    const browser = await require("playwright").chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1120, height: 780 } });
    page.setDefaultTimeout(12000);
    const b = (name) => page.getByRole("button", { name, exact: true }),
      f = (name) => page.getByLabel(name, { exact: true });
    await page.goto(origin + "/?view=schema");
    await b("Save design").waitFor();
    await page.locator("#upload").setInputFiles({
      name: "checks.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(d)),
    });
    await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
    await page.waitForFunction(() => localStorage.getItem("kimepop.design.1")?.includes("schedule-lab"));
    await page.goto(origin + "/?view=workflow&module=submission");
    await b("Schedule checks").click();
    await f("First check in UTC").fill("2025-01-08T14:00:00Z");
    await f("Daily in a time zone").check();
    await f("Time zone").fill("Bad/Zone");
    await b("Review schedule").click();
    await page
      .getByRole("alert")
      .filter({ hasText: /time zone/ })
      .waitFor();
    await f("Time zone").fill("America/New_York");
    await f("Maximum attempts").fill("2");
    await f("Initial retry delay (seconds)").fill("2");
    await f("Notify a team when work is overdue").check();
    await f("Responsible team").fill("review");
    await f("Escalation team").fill("supervisor");
    await f("Escalate after minutes").fill("30");
    await b("Review schedule").click();
    await b("Save schedule").click();
    await page.reload();
    await b("Schedule checks").waitFor();
    const download = page.waitForEvent("download");
    await b("Save design").click();
    const file = path.join(temp, "checks.json");
    await (await download).saveAs(file);
    const input = JSON.parse(fs.readFileSync(file));
    assert.deepEqual(input.modules[0].behavior.schedule, {
      zone: "America/New_York",
      minutes: 0,
      first: "2025-01-08T14:00:00Z",
      attempts: 2,
      version: 1,
      backoff: 2,
      notification: {team:"review",template:"overdue",escalation:"supervisor",after:30},
    });
    if (process.env.KP_EVIDENCE)
      fs.copyFileSync(file, path.join(process.env.KP_EVIDENCE, "scheduled.kimepop.json"));
    await browser.close();
    let cwd = temp;
    const env = { PATH: process.env.PATH, HOME: os.homedir(), GOWORK: "off", GOMAXPROCS: "3" };
    const run = (tool, ...args) =>
      execFileSync(tool, args, {
        cwd,
        env:
          tool === process.env.KIMEPOP_GO ? { ...env, KIMEPOP_NODE_CLI: process.env.KIMEPOP_NODE_CLI } : env,
        stdio: "pipe",
        timeout: 180000,
      }).toString();
    run(process.env.KIMEPOP_GO, "build-design", file, "-o", "source.zip");
    run("unzip", "-q", "source.zip");
    cwd = path.join(temp, d.name);
    run("go", "build", "-o", "worker", "./cmd/deadlines");
    run("go", "build", "-o", "server", ".");
    const socket = net.createServer().listen(0, "127.0.0.1");
    await once(socket, "listening");
    const port = socket.address().port;
    socket.close();
    const conn = db.uri("kp_work") + "?sslmode=disable";
    const runtime = {
      ...env,
      DB_DRIVER: "postgres",
      DATABASE_URL: conn,
      HOST: "127.0.0.1",
      PORT: String(port),
      APP_ENV: "development",
      JWT_SECRET: require("node:crypto").randomBytes(48).toString("hex"),
    };
    const job = (...args) =>
      execFileSync("./worker", args, { cwd, env: runtime, stdio: "pipe", timeout: 15000 }).toString();
    const get = () => Object.values(JSON.parse(job("status")))[0];
    job("activate");
    job("activate");
    const id = get().ID;
    // The application table is intentionally absent on the first attempt.
    assert.throws(
      () => job("run-once"),
      (e) => e.status === 1,
    );
    const failure = get();
    assert.equal(failure.Status, "waiting");
    assert.equal(failure.Attempt, 1);
    assert.equal(Date.parse(failure.Next) - Date.parse(failure.History.at(-1).At), 2000);
    service = spawn("./server", [], { cwd, env: runtime, stdio: "ignore" });
    let ready = false;
    for (let n = 0; n < 150; n++) {
      assert.equal(service.exitCode, null);
      try {
        if ((await fetch("http://127.0.0.1:" + port + "/health")).ok) {
          ready = true;
          break;
        }
      } catch {}
      await delay(100);
    }
    assert.ok(ready);
    const base = "http://127.0.0.1:" + port;
    const token = (permissions) =>
      require("jsonwebtoken").sign({ userId: "scheduler", permissions }, runtime.JWT_SECRET, {
        expiresIn: "10m",
      });
    const monitor = token(["submission:read", "submission:deadlineHistory"]);
    const status = (who) =>
      fetch(base + "/portal/deadlines/" + id, { headers: { authorization: "Bearer " + who } });
    assert.equal((await status(token(["submission:*"]))).status, 403);
    assert.equal((await status(token(["submission:deadlineHistory"]))).status, 403);
    assert.equal((await status(monitor)).status, 200);
    client = new (require("pg").Client)({ connectionString: conn });
    await client.connect();
    await client.query("BEGIN");
    await client.query("LOCK TABLE kp_records IN ACCESS EXCLUSIVE MODE");
    await delay(Math.max(0, Date.parse(failure.Next) - Date.now() + 10));
    const worker = spawn("./worker", ["run-once"], { cwd, env: runtime, stdio: "ignore" });
    t.after(() => {
      if (worker.exitCode === null && worker.signalCode === null) worker.kill();
    });
    let active;
    for (let n = 0; n < 60; n++) {
      active = get();
      if (active.Status === "running") break;
      await delay(100);
    }
    assert.equal(active.Status, "running");
    assert.equal(active.Token, "");
    const runStatus = (await (await status(monitor)).json()).data;
    assert.equal(runStatus.state, "running");
    assert.ok(runStatus.until);
    assert.doesNotMatch(JSON.stringify(runStatus), /Token|password|DATABASE_URL|overdue|needsReview/i);
    const exit = once(worker, "exit");
    worker.kill("SIGKILL");
    await exit;
    await client.query("ROLLBACK");
    await client.end();
    client = null;
    job("run-once");
    assert.equal(get().Status, "running");
    await delay(Math.max(0, Date.parse(active.Until) - Date.now() + 100));
    job("run-once");
    const exhausted = get();
    assert.equal(exhausted.Status, "failed");
    assert.equal(exhausted.History.at(-1).Action, "timeout");
    job("retry", id);
    // Only the disposable fixture clock is backdated. The populated rows
    // and policy fingerprints come from actual generated HTTP commands.
    const request=async (method,suffix,body,code)=>{
      const result=await fetch(base+"/api/v1/submissions"+suffix,{
        method,headers:{authorization:"Bearer "+token(["submission:*","workflow:human"]),"content-type":"application/json"},
        body:JSON.stringify(body),
      });
      assert.equal(result.status,code,method+" "+suffix.split("/").at(-1));
      return (await result.json()).data;
    };
    for(const ref of ["EX-10","EX-11"]){
      const row=await request("POST","",{reference:ref,category:"academic",proposal:"study",amount:"19.99",rate:"0.075"},201);
      await request("PATCH","/"+row.submissionId+"/submit",{},200);
      if (ref==="EX-11")await request("PATCH","/"+row.submissionId+"/withdraw",{},200);
    }
    client=new (require("pg").Client)({connectionString:conn});
    await client.connect();
    const seeded=await client.query("UPDATE kp_records SET data=jsonb_set(data,'{metadata,workflow,enteredAt}',to_jsonb('2024-01-08T15:00:00Z'::text)) WHERE module='submission'");
    assert.equal(seeded.rowCount,2);
    const fsKey=path.join(temp,"gateway-key.pem"),ca=path.join(temp,"gateway.pem");
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1","-keyout",fsKey,"-out",ca],{stdio:"pipe"});
    const messages=[];
    const gateway=require("node:https").createServer({key:fs.readFileSync(fsKey),cert:fs.readFileSync(ca)},async(req,res)=>{
      let raw="";
      for await(const part of req)raw+=part;
      const notice=JSON.parse(raw);
      const signed="kimepop-webhook-v1\ndeadline\n"+req.headers["x-kimepop-time"]+"\n"+raw;
      const signature=require("node:crypto").createHmac("sha256",runtime.KIMEPOP_DEADLINE_KEY).update(signed).digest("hex");
      if(req.headers["x-kimepop-signature"]!==signature||notice.id!==req.headers["idempotency-key"]||req.url!=="/receive"){
        res.writeHead(400).end();
        return;
      }
      messages.push(notice);
      res.writeHead(202,{"X-Receipt":"accepted-"+messages.length}).end();
    }).listen(0,"127.0.0.1");
    t.after(()=>gateway.close());
    await once(gateway,"listening");
    runtime.KIMEPOP_DEADLINE_CA=ca;
    runtime.KIMEPOP_DEADLINE_KEY=require("node:crypto").randomBytes(48).toString("hex");
    runtime.KIMEPOP_DEADLINE_URL="https://127.0.0.1:"+gateway.address().port+"/receive";
    const execute=require("node:util").promisify(require("node:child_process").execFile);
    const output=JSON.parse((await execute("./worker",["run-once"],{cwd,env:runtime,timeout:30000})).stdout);
    assert.equal(output.overdue,1);
    assert.deepEqual(messages.map(v=>v.recipient),["review","supervisor"]);
    assert.doesNotMatch(JSON.stringify(messages),/EX-1|academic|study|scheduler/);
    const rows=await client.query("SELECT state, attempts, receipt FROM kp_deadline_receipts ORDER BY receipt");
    assert.deepEqual(rows.rows,["accepted-1","accepted-2"].map(receipt=>({state:"accepted",attempts:1,receipt})));
    const idOfNotice=messages[0].id;
    runtime.KIMEPOP_DELIVERY_KEY=require("node:crypto").randomBytes(48).toString("hex");
    const signature=require("node:crypto").createHmac("sha256",runtime.KIMEPOP_DELIVERY_KEY)
      .update("kimepop-delivered-v1\n"+idOfNotice+"\naccepted-1").digest("hex");
    const confirm=id=>execFileSync("./worker",["confirm"],{cwd,env:runtime,stdio:"pipe",timeout:15000,
      input:JSON.stringify({id,receipt:"accepted-1",signature})});
    assert.throws(()=>confirm(messages[1].id));
    confirm(idOfNotice);
    confirm(idOfNotice);
    assert.deepEqual((await client.query("SELECT state FROM kp_deadline_receipts ORDER BY receipt")).rows.map(r=>r.state),["confirmed","accepted"]);
    await client.end();client=null;
    console.log("Signed loopback HTTPS gateway accepted one overdue notice and one escalation. Withdrawn record omitted.");
    assert.equal(output.needsReview, 0);
    const after = get();
    assert.equal(after.Status, "waiting");
    assert.equal(after.History.filter((v) => v.Action === "complete").length, 1);
    assert.equal(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "America/New_York",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(after.Next)),
      "09:00",
    );
    const portal = await require("playwright").chromium.launch();
    t.after(() => portal.close());
    const history = await portal.newPage({ viewport: { width: 320, height: 740 }, reducedMotion: "reduce" });
    await history.goto(base + "/portal");
    await history.getByLabel("Application access token").fill(monitor);
    const act = (name) =>
      history.getByRole("button", { name, exact: true }).press("Enter", { timeout: 5000 });
    await act("Continue");
    await act("Deadline history");
    await history.getByText("Lease expired", { exact: true }).waitFor({ timeout: 5000 });
    await history.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    assert.equal(await history.evaluate(() => document.documentElement.scrollWidth), 320);
    if (process.env.KP_EVIDENCE)
      await history.screenshot({ path: path.join(process.env.KP_EVIDENCE, "deadline-history.png") });
    job("cancel", id);
    await act("Refresh history");
    await history.getByText("Cancelled", { exact: true }).first().waitFor({ timeout: 5000 });
    await act("Close history");
    assert.equal(await history.evaluate(() => document.activeElement.textContent), "Deadline history");
    await portal.close();
    job("activate");
    assert.equal(get().Status, "cancelled");
    assert.throws(
      () => job("retry", id),
      (e) => e.status === 1,
    );
    console.log(
      db.version,
      "lost lease, exhausted retries, recovery, 09:00 local and cancellation persisted",
    );
    for (const args of [
      ["mod", "verify"],
      ["build", "./..."],
      ["vet", "./..."],
      ["test", "-race", "-count=1", "./..."],
    ])
      run("go", ...args);
  },
);
