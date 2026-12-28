// Synthetic local business acceptance. The generator is the only source writer.
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  net = require("node:net"),
  path = require("node:path"),
  os = require("node:os"),
  jwt = require("jsonwebtoken");
const { once } = require("node:events"),
  { randomBytes } = require("node:crypto"),
  { spawn, execFileSync } = require("node:child_process");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cli = process.env.KIMEPOP_GO;
async function port() {
  const s = net.createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const port = s.address().port;
  s.close();
  return port;
}
test(
  "fictional regulated requests use isolated services, server rules, receipts and exact amounts",
  { timeout: 1200000 },
  async (t) => {
    const { pilot } = await import("../../examples/regulatory/design.mjs");
    const integrated = process.env.KP_INTEGRATED === "1";
    const d = integrated
      ? JSON.parse(
          fs.readFileSync(path.join(__dirname, "../../examples/regulatory/http-scenario.kimepop.json")),
        )
      : pilot();
    if (integrated) {
      assert.equal(d.modules[0].behavior.recordScope, "assigned");
      assert.ok(d.modules.slice(1).every((m) => m.behavior.recordScope === "register"));
      assert.deepEqual(d.modules[0].behavior.release.document, {
        formats: ["txt"],
        maxKiB: 7680,
        scan: true,
        signature: true,
      });
    } else assert.deepEqual(d, pilot());
    const registers = process.env.KP_SHARED_REGISTER === "1";
    if (registers) for (const m of d.modules.slice(1)) m.behavior.recordScope = "register";
    const downloaded = process.env.KP_VERIFIED_ARCHIVE;
    const protectedFiles = integrated || process.env.KP_DOCUMENT_CHECKS === "1";
    if (protectedFiles && !integrated) {
      d.modules[0].behavior.release.minutes = 120;
      d.modules[0].behavior.release.document = {
        formats: ["txt"],
        maxKiB: 7680,
        scan: true,
        signature: true,
      };
    }
    if (process.env.KP_CLASSIFIED === "1") {
      assert.ok(protectedFiles && !downloaded);
      d.modules[0].behavior.release.document.classification = "restricted";
    }
    if (downloaded && !integrated) {
      d.modules[0].behavior.release.minutes = 120;
      assert.deepEqual(
        JSON.parse(
          fs.readFileSync(
            path.join(
              __dirname,
              protectedFiles
                ? "../../examples/regulatory/protected.kimepop.json"
                : "../../examples/regulatory/delegated.kimepop.json",
            ),
          ),
        ),
        d,
      );
    }
    const ordered = process.env.KP_ORDERED === "1";
    if(ordered){
      assert.ok(!downloaded);
      for(const link of d.architecture.integrations) if(link.protocol==="event"){link.ordered=true;link.version++}
    }
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-pilot-")));
    if (process.env.KP_KEEP_PILOT) fs.writeFileSync(process.env.KP_KEEP_PILOT, dir);
    else t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "pilot.json"), JSON.stringify(d));
    const environment = { PATH: process.env.PATH, HOME: os.homedir(), GOWORK: "off" };
    function run(cwd, cmd, ...args) {
      const start = performance.now();
      try {
        return execFileSync(cmd, args, {
          cwd,
          env: { ...environment, ...(cmd === cli ? { KIMEPOP_NODE_CLI: process.env.KIMEPOP_NODE_CLI } : {}) },
          stdio: "pipe",
          timeout: 240000,
        });
      } catch (e) {
        console.log(e.stderr?.toString().slice(0, 350), e.stdout?.toString().slice(-400));
        throw e;
      } finally {
        console.log(path.basename(cmd), args[0], Math.round(performance.now() - start) + "ms");
      }
    }
    run(dir, cli, "build-design", "pilot.json", "-o", "pilot.zip");
    if (downloaded) {
      // Never execute arbitrary supplied sources. Match the entire archive
      // against fresh output from this exact saved design first.
      const archive = fs.readFileSync(downloaded);
      assert.ok(
        archive.equals(fs.readFileSync(path.join(dir, "pilot.zip"))),
        "GUI archive differs from matching CLI",
      );
      fs.writeFileSync(path.join(dir, "verified.zip"), archive);
      console.log("GUI archive matches freshly built CLI output");
    }
    run(dir, "unzip", "-q", downloaded ? "verified.zip" : "pilot.zip");
    let activeRecord;
    const services = new Map();
    for (const { name } of d.architecture.services) {
      const cwd = path.join(dir, d.name, "services", name);
      if (integrated) run(cwd, cli, "doctor", "--strict");
      const p = await port();
      const env = {
        ...environment,
        DB_DRIVER: "sqlite",
        DATABASE_URL: path.join(dir, name + ".db"),
        HOST: "127.0.0.1",
        PORT: String(p),
        APP_ENV: "development",
        JWT_SECRET: randomBytes(40).toString("hex"),
      };
      const token = (userId, permissions, extra = {}) => {
        if (integrated && name === d.name) {
          const assigned = ["reviewer", "decision", "custodian", "supervisor", "issuer", "auditor"];
          permissions = [...new Set([...permissions, "workflow:human"])];
          if (activeRecord && assigned.includes(userId))
            permissions.push("submission:assigned:" + activeRecord);
        }
        return jwt.sign({ userId, permissions, ...extra }, env.JWT_SECRET, { expiresIn: "20m" });
      };
      let proc;
      const base = "http://127.0.0.1:" + p;
      async function start() {
        proc = spawn("./local-service", [], { cwd, env, stdio: "ignore" });
        for (let i = 0; i < 250; i++) {
          assert.equal(proc.exitCode, null, name + " stopped");
          try {
            if ((await fetch(base + "/health")).ok) return;
          } catch {}
          await sleep(100);
        }
        throw Error(name + " unavailable");
      }
      async function stop() {
        if (proc && proc.exitCode === null && proc.signalCode === null) {
          const end = once(proc, "exit");
          proc.kill();
          await end;
        }
      }
      t.after(stop);
      const request = async (method, route, body, code, who = "author", permissions = ["submission:*"]) => {
        const response = await fetch(base + "/api/v1/" + route, {
          method,
          headers: { authorization: "Bearer " + token(who, permissions), "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const result = await response.json();
        console.log(
          name,
          method,
          route
            .split("/")
            .at(-1)
            .replace(/[a-f0-9-]{36}/, "record"),
          response.status,
          result.error?.code || "",
        );
        assert.ok(
          [code].flat().includes(response.status),
          route.split("/").at(-1) + " expected " + code + " received " + response.status,
        );
        return result.data;
      };
      services.set(name, { cwd, base, env, token, start, stop, request });
      run(cwd, "go", "build", "-mod=readonly", "-o", "local-service", ".");
    }
    for (const link of d.architecture.integrations) {
      const source = services.get(link.source),
        target = services.get(link.target);
      const prefix = "KIMEPOP_LINK_" + link.id.toUpperCase().replaceAll("-", "_");
      source.env[prefix + "_ORIGIN"] = target.base;
      source.env[prefix + "_TOKEN"] = target.token(
        "service:" + link.source + ":" + link.id,
        [link.permission],
        { principalType: "service" },
      );
    }
    const authority = services.get("entitlements");
    const issuing = services.get("casework");
    issuing.env.KIMEPOP_DELEGATION_ENTITLEMENTS_ORIGIN = authority.base;
    issuing.env.KIMEPOP_DELEGATION_ENTITLEMENTS_TOKEN = authority.token(
      "delegation-reader",
      ["mandate:read"],
      { principalType: "service" },
    );
    const privateKeys = {};
    if (protectedFiles) {
      issuing.env.KIMEPOP_DOCUMENT_AUDIENCE = "casework-local";
      issuing.env.KIMEPOP_DOCUMENT_RECEIPTS = path.join(dir, "proofs");
      fs.mkdirSync(issuing.env.KIMEPOP_DOCUMENT_RECEIPTS, { mode: 0o700 });
      for (const role of ["scan", "signature"]) {
        const { publicKey, privateKey } = require("node:crypto").generateKeyPairSync("ed25519");
        issuing.env["KIMEPOP_DOCUMENT_" + role.toUpperCase() + "_KEY"] = Buffer.from(
          publicKey.export({ format: "jwk" }).x,
          "base64url",
        ).toString("base64");
        privateKeys[role] = privateKey;
      }
    }
    for (const s of [...services.values()].reverse()) await s.start();
    const primary = services.get(d.name),
      api = primary.request;
    const apply = (ref, category) =>
      api(
        "POST",
        "submissions",
        { reference: ref, category, proposal: "study", amount: "19.99", rate: "0.075" },
        201,
      );
    const contract = JSON.parse(fs.readFileSync(path.join(primary.cwd, "internal/modules/openapi.json")));
    const recordPath = "/api/v1/submissions/{submissionId}";
    for (const name of ["submit", "correct", "resubmit", "decide", "issue", "revoke"]) {
      const command = d.modules[0].behavior.customActions[name];
      const operation = contract.paths[recordPath + "/" + command.path]?.[command.method.toLowerCase()];
      assert.equal(operation?.summary, name);
      assert.equal(operation["x-permission"], command.permission);
      assert.equal(operation["x-event"], "SUBMISSION_" + command.event);
      assert.equal(operation.responses["200"].content["application/json"].schema.properties.data.$ref,
        "#/components/schemas/submission");
      assert.ok(operation.responses["422"]);
    }
    const download = contract.paths[recordPath + "/files/{attachmentKey}"]?.get;
    assert.equal(download?.summary, "downloadFile");
    assert.ok(download.responses["200"].content["application/octet-stream"]);
    const issue = contract.paths[recordPath + "/issue"].patch;
    assert.equal(
      issue?.parameters?.some((p) => p.name === "X-Kimepop-Delegation" && p.in === "header" && p.required),
      true,
    );
    assert.equal(issue["x-delegation"]?.provider, "entitlements");
    if (protectedFiles) assert.deepEqual(issue["x-document-policy"], d.modules[0].behavior.release.document);
    assert.ok(issue.responses["403"]);
    const workerPath = path.join(primary.cwd, "deadline-worker");
    run(primary.cwd, "go", "build", "-o", workerPath, "./cmd/deadlines");
    const workerEnv = { ...environment, DB_DRIVER: "sqlite", DATABASE_URL: primary.env.DATABASE_URL };
    const job = (cmd) =>
      execFileSync(workerPath, [cmd], {
        cwd: primary.cwd,
        env: workerEnv,
        stdio: "pipe",
        timeout: 20000,
      }).toString();
    job("activate");
    job("activate");
    assert.equal(Object.values(JSON.parse(job("status")))[0].Status, "waiting");
    const first = await apply("EX-01", "academic");
    assert.equal(first.charge, "1.50");
    activeRecord = first.submissionId;
    const pathID = "submissions/" + first.submissionId;
    if (integrated) {
      await api("GET", pathID, undefined, 403, "unassigned");
      assert.deepEqual(await api("GET", "submissions", undefined, 200, "unassigned"), []);
    }
    const step = (op, code, user = "author", permissions = ["submission:*", "workflow:human"]) =>
      api("PATCH", pathID + "/" + op, {}, code, user, permissions);
    let mandate;
    const browser = await require("playwright").chromium.launch();
    t.after(() => browser.close());
    async function portal(who, command, expected) {
      const page = await browser.newPage({ viewport: { width: 768, height: 900 } });
      page.setDefaultTimeout(5000);
      try {
        const b = (name) => page.getByRole("button", { name, exact: true });
        await page.goto(primary.base + "/portal");
        const grants = ["submission:read", "workflow:human"];
        if (command) grants.push("submission:" + command);
        if (command === "issue") grants.push("purpose:release");
        await page.getByLabel("Application access token").fill(primary.token(who, grants));
        await b("Continue").click();
        if (command === "correct") {
          const queue = b("correct · submitted");
          await queue.press("Enter", { timeout: 2300 });
          await page.getByText("1 record · submitted", { exact: true }).waitFor();
          assert.equal(await queue.getAttribute("aria-pressed"), "true");
          if (process.env.KP_EVIDENCE)
            await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "review-queue.png") });
          await b("EX-01").click();
          await b("Close").press("Enter");
          assert.ok(await b("EX-01").evaluate((e) => e === document.activeElement));
          assert.equal(await queue.getAttribute("aria-pressed"), "true");
        }
        await b("EX-01").click();
        await page.getByText(/^Status · /).waitFor();
        if (!command) {
          assert.equal(await b("submit").count(), 0);
          assert.equal(await b("Timeline").count(), 0);
          return;
        }
        await b(command).click();
        await b("Cancel").press("Enter");
        await b(command).click();
        if (command === "issue") await page.getByLabel("Delegation ID", { exact: true }).fill(mandate);
        await b("Confirm " + command).click();
        if (command === "correct") {
          await page.getByText("correct completed. The record left this queue.", { exact: true }).waitFor();
          const all = b("All records");
          await all.press("Enter");
          await b("EX-01").waitFor();
        } else await page.getByText(command + " completed.", { exact: true }).waitFor();
        assert.equal((await api("GET", pathID, undefined, 200)).status, expected);
        console.log("Portal", who, command, expected);
      } finally {
        await page.close();
      }
    }
    await portal("auditor");
    await portal("author", "submit", "submitted");
    const firstReceipt = (await api("GET", pathID, undefined, 200)).metadata.workflow.receipt;
    assert.equal(firstReceipt.status, "submitted");
    assert.match(firstReceipt.id, /^[a-f0-9]{64}$/);
    const asyncRun = require("node:util").promisify(require("node:child_process").execFile);
    const outputs = await Promise.all(
      [0, 1].map(() =>
        asyncRun(workerPath, ["run-once"], { cwd: primary.cwd, env: workerEnv, timeout: 20000 }),
      ),
    );
    const work = outputs.map((o) => o.stdout.trim()).filter(Boolean);
    assert.equal(work.length, 1);
    const report = JSON.parse(work[0]);
    assert.equal(report.needsReview, 0);
    assert.equal(report.overdue, 0);
    const state = Object.values(JSON.parse(job("status")))[0];
    assert.equal(state.Status, "done");
    assert.equal(state.Token, "");
    assert.equal(state.History.filter((v) => v.Action === "leased").length, 1);
    console.log("Two workers · one completed check");
    const tests = run(
      primary.cwd,
      "go",
      "test",
      "-v",
      "-run",
      "TestBusinessScenarios",
      "./internal/modules/submission",
    ).toString();
    assert.match(tests, /PASS: TestBusinessScenarios\/missing/);
    assert.match(tests, /PASS: TestBusinessScenarios\/endorsed/);
    await step("complete", 422, "reviewer");
    await portal("reviewer", "correct", "correction");
    const bytes = Buffer.from("Synthetic evidence only. ".repeat(300000));
    const files = primary.base + "/api/v1/" + pathID + "/files";
    const headers = (who) => ({ authorization: "Bearer " + primary.token(who, ["submission:*"]) });
    const submitPage = await browser.newPage({ viewport: { width: 1120, height: 780 }, colorScheme: "dark" });
    submitPage.setDefaultTimeout(15000);
    await submitPage.goto(primary.base + "/portal");
    await submitPage
      .getByLabel("Application access token")
      .fill(
        primary.token("author", [
          "submission:read",
          "submission:listFiles",
          "submission:uploadFile",
          "submission:update",
        ]),
      );
    const press = (name) => submitPage.getByRole("button", { name, exact: true }).click();
    await press("Continue");
    await press("EX-01");
    await press("Document versions");
    const control = submitPage.getByLabel("Choose a document");
    if (protectedFiles) {
      assert.equal(await control.getAttribute("accept"), ".txt");
      await submitPage.getByText(/7680 KiB/).waitFor();
      for (const [name, body] of [
        ["review.csv", "a,b"],
        ["too-large.txt", "a".repeat(7680 * 1024 + 1)],
      ]) {
        const form = new FormData();
        form.set("file", new Blob([body], { type: "text/plain" }), name);
        const rejected = await fetch(files, { method: "POST", headers: headers("author"), body: form });
        assert.equal(rejected.status, 400);
      }
      assert.equal((await api("GET", pathID + "/files", undefined, 200)).length, 0);
    }
    const selected = { name: "minutes.txt", mimeType: "text/plain", buffer: bytes };
    await control.setInputFiles(selected);
    const material = submitPage.locator("#material");
    const limits = submitPage.locator("#upload-limits");
    assert.match(await limits.innerText(), /Uploading adds a version/);
    assert.equal(await material.getByRole("status").innerText(), "minutes.txt · text/plain · " + bytes.length + " bytes");
    await press("Clear file");
    assert.equal(await material.getByRole("status").innerText(), "No file selected.");
    assert.match(await limits.innerText(), /Choose it separately/);
    assert.equal(await control.inputValue(), "");
    await control.setInputFiles(selected);
    await submitPage.setViewportSize({ width: 320, height: 690 });
    await submitPage.evaluate(() => document.documentElement.style.fontSize = "200%");
    await control.scrollIntoViewIfNeeded();
    assert.ok(await submitPage.locator("#versions").evaluate(n => n.scrollWidth <= n.clientWidth + 1));
    if (process.env.KP_EVIDENCE)
      await submitPage.screenshot({ path: path.join(process.env.KP_EVIDENCE, "pilot-upload-small.png") });
    await submitPage.evaluate(() => document.documentElement.style.fontSize = "100%");
    await submitPage.setViewportSize({ width: 1120, height: 780 });
    if (process.env.KP_EVIDENCE)
      await submitPage.screenshot({ path: path.join(process.env.KP_EVIDENCE, "pilot-upload.png") });
    await press("Upload version");
    await submitPage.getByText(/Uploaded and verified/).waitFor();
    const [{ fileId, sha256 }] = await api("GET", pathID + "/files", undefined, 200);
    await press("EX-01");
    await press("Document versions");
    await press("Use minutes.txt");
    await submitPage.getByText("Document version selected.", { exact: true }).waitFor();
    await submitPage.close();
    const selectedRecord = await api("GET", pathID, undefined, 200);
    assert.equal(selectedRecord.evidence.fileId, fileId);
    assert.equal(selectedRecord.evidence.sha256, sha256);
    assert.equal(sha256, require("node:crypto").createHash("sha256").update(bytes).digest("hex"));
    assert.match(fileId, /^[A-Z2-7]+$/);
    const getFile = async (user, status, extra = {}) => {
      const res = await fetch(files + "/" + fileId, { headers: { ...headers(user), ...extra } });
      assert.equal(res.status, status);
      if (status === 200) assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
      console.log("document", user, res.status);
    };
    await getFile("author", 403);
    await api("PATCH", pathID, { endorsement: "board", evidence: { fileId, sha256: "0".repeat(64) } }, 422);
    await api("PATCH", pathID, { endorsement: "board" }, 200);
    await step("resubmit", 200);
    const nextReceipt = (await api("GET", pathID, undefined, 200)).metadata.workflow.receipt;
    assert.equal(nextReceipt.status, "submitted");
    assert.notEqual(nextReceipt.id, firstReceipt.id);
    assert.ok(nextReceipt.revision > firstReceipt.revision);
    await primary.stop();
    await primary.start();
    const afterRestart = await api("GET", pathID, undefined, 200);
    assert.equal(afterRestart.reference, "EX-01");
    assert.deepEqual(afterRestart.metadata.workflow.receipt, nextReceipt);
    await step("complete", 200, "reviewer");
    await step("decide", 403);
    await step("decide", 403, "reviewer", ["submission:read"]);
    await step("hold", 200, "custodian", ["submission:hold", "workflow:human", "workflow:hold"]);
    await getFile("author", 403);
    await step("decide", 422, "decision");
    await step("issue", 403, "issuer");
    await step("resume", 403, "custodian", ["submission:resume", "workflow:human", "workflow:release"]);
    await step("resume", 200, "supervisor", ["submission:resume", "workflow:human", "workflow:release"]);
    // Local authority fixture. No external scan or signature is asserted.
    function receipt(role, digest = sha256, duration = 900) {
      const now = Math.floor(Date.now() / 1000),
        start = String(now - 60),
        end = String(now + duration);
      const body = [
        "kimepop-document-v1",
        role,
        "casework-local",
        "submission",
        first.submissionId,
        fileId,
        digest,
        start,
        end,
      ].join("\n");
      const signature = require("node:crypto")
        .sign(null, Buffer.from(body), privateKeys[role])
        .toString("base64");
      const dest = path.join(issuing.env.KIMEPOP_DOCUMENT_RECEIPTS, fileId + "." + role);
      fs.writeFileSync(dest, [start, end, signature].join(" "), { mode: 0o600 });
      return dest;
    }
    if (protectedFiles) {
      await step("decide", 403, "decision");
      receipt("scan");
      await step("decide", 403, "decision");
      receipt("signature", "0".repeat(64));
      await step("decide", 403, "decision");
      receipt("signature", sha256, -1);
      await step("decide", 403, "decision");
      assert.equal((await api("GET", pathID, undefined, 200)).status, "complete");
      receipt("signature");
    }
    await portal("decision", "decide", "approved");
    await step("issue", 403, "decision");
    const createMandate = async (extra) =>
      (
        await authority.request(
          "POST",
          "mandates",
          {
            delegate: "issuer",
            resource: first.submissionId,
            operation: "submission:issue",
            tenant: "default",
            purpose: "release",
            validFrom: new Date(Date.now() - 3600000).toISOString(),
            validUntil: new Date(Date.now() + 3600000).toISOString(),
            ...extra,
          },
          201,
          "registrar",
          ["mandate:create"],
        )
      ).mandateId;
    async function attemptIssue(id, purpose = true, who = "issuer", claims = {}) {
      const grants = ["submission:issue", "workflow:human"];
      if (purpose) grants.push("purpose:release");
      const res = await fetch(primary.base + "/api/v1/" + pathID + "/issue", {
        method: "PATCH",
        headers: {
          authorization: "Bearer " + primary.token(who, grants, claims),
          "Content-Type": "application/json",
          "X-Kimepop-Delegation": id,
        },
        body: "{}",
      });
      assert.equal(res.status, 403, "invalid delegation should be rejected");
    }
    for (const extra of [
      { delegate: "other" },
      { tenant: "other" },
      { operation: "submission:deny" },
      { purpose: "lookup" },
      { resource: "wrong" },
      { validUntil: new Date(Date.now() - 60000).toISOString() },
    ]) {
      await attemptIssue(await createMandate(extra));
    }
    const revoked = await createMandate({});
    if (registers || integrated)
      await authority.request("PATCH", "mandates/" + revoked + "/revoke", {}, 403, "another-registrar", [
        "mandate:revoke",
      ]);
    assert.equal(
      (await authority.request("GET", "mandates/" + revoked, undefined, 200, "auditor", ["mandate:read"]))
        .status,
      "active",
    );
    await authority.request("PATCH", "mandates/" + revoked + "/revoke", {}, 200, "registrar", [
      "mandate:revoke",
    ]);
    await attemptIssue(revoked);
    mandate = await createMandate({});
    await attemptIssue(mandate, false);
    for (const claims of [
      { principalType: "service" },
      { purpose: "other" },
      { tenant: "unrelated" },
      { orgId: "other" },
    ]) {
      await attemptIssue(mandate, true, "issuer", claims);
    }
    await attemptIssue(await createMandate({ delegate: "decision" }), true, "decision");
    await authority.stop();
    await attemptIssue(mandate);
    await authority.start();
    assert.equal((await api("GET", pathID, undefined, 200)).status, "approved");
    console.log(
      "wrong assignment, tenant, operation, purpose, resource, expired, revoked, missing purpose, decision recorder and unavailable authority denied",
    );
    const alerts = services.get("alerts");
    await alerts.stop();
    if (protectedFiles) {
      receipt("scan", sha256, -1);
      await attemptIssue(mandate);
      receipt("scan");
    }
    await portal("issuer", "issue", "granted");
    const queued = () =>
      Number(
        execFileSync(
          "sqlite3",
          [
            "-readonly",
            "-cmd",
            ".timeout 5000",
            primary.env.DATABASE_URL,
            "select count(*) from kp_records where module='_kp_link_outbox' and json_extract(data,'$.link')='send-casework-alerts' and json_extract(data,'$.attempts')>=1",
          ],
          { stdio: "pipe" },
        )
          .toString()
          .trim(),
      );
    for (let i = 0; i < 60 && !queued(); i++) await sleep(50);
    assert.equal(queued(), 1);
    await primary.stop();
    await alerts.start();
    await primary.start();
    console.log("unavailable alert destination, one persisted attempt, both services restarted");

    await getFile("reviewer", 403);
    await getFile("author", 403, { Range: "bytes=0-20" });
    if (protectedFiles) {
      fs.unlinkSync(receipt("signature"));
      await getFile("author", 403);
      receipt("signature");
    }
    if (process.env.KP_CLASSIFIED === "1") {
      // Fault injection is limited to this run's private SQLite fixture.
      // Preserve the original bytes and metadata, and never alter generated code.
      assert.ok(primary.env.DATABASE_URL.startsWith(dir + path.sep));
      const sql = query => run(dir, "sqlite3", "-cmd", ".timeout 10000", primary.env.DATABASE_URL, query).toString().trim();
      const match = "module='submission' AND id='" + fileId + "'";
      assert.equal(sql("SELECT count(*) FROM kp_files WHERE " + match), "1");
      const custody = sql("SELECT json_extract(event,'$.metadata.classification'),json_extract(event,'$.metadata.documentVersion'),json_extract(event,'$.metadata.sha256') FROM kp_audit WHERE json_extract(event,'$.eventName')='SUBMISSION_FILE_UPLOADED' AND json_extract(event,'$.metadata.fileId')='" + fileId + "'");
      assert.equal(custody, "restricted|1|" + sha256);
      sql("BEGIN IMMEDIATE; CREATE TABLE fixture_backup AS SELECT body FROM kp_files WHERE " + match +
          "; UPDATE kp_files SET body=zeroblob(length(body)) WHERE " + match + "; COMMIT;");
      try {
        const failed = await fetch(files + "/" + fileId, {headers:headers("author")});
        assert.equal(failed.status,500);
        assert.ok((await failed.arrayBuffer()).byteLength < 4096);
      } finally {
        sql("BEGIN IMMEDIATE; UPDATE kp_files SET body=(SELECT body FROM fixture_backup) WHERE " +
          match + "; DROP TABLE fixture_backup; COMMIT;");
      }
      console.log("Restricted custody verified. Equal-length damaged content blocked. Original bytes restored.");
    }
    await getFile("author", 200);
    const filePage = await browser.newPage({ viewport: { width: 320, height: 740 } });
    filePage.setDefaultTimeout(9000);
    await filePage.goto(primary.base + "/portal");
    await filePage
      .getByLabel("Application access token")
      .fill(primary.token("author", ["submission:read", "submission:downloadFile", "submission:listFiles"]));
    const select = (name) => filePage.getByRole("button", { name, exact: true });
    await select("Continue").click();
    await select("EX-01").click();
    await select("Document versions").click();
    await filePage.getByText(sha256, { exact: true }).waitFor();
    if (process.env.KP_CLASSIFIED === "1")
      await filePage.getByText("Document classification · restricted", {exact:true}).waitFor();
    if (process.env.KP_EVIDENCE)
      await filePage.screenshot({ path: path.join(process.env.KP_EVIDENCE, "pilot-download.png") });
    const dl = filePage.waitForEvent("download");
    await select("Download minutes.txt").click();
    assert.deepEqual(fs.readFileSync(await (await dl).path()), bytes);
    await filePage.close();
    // Stop consuming after the first read. Socket backpressure holds a real
    // response open until the other identity's revocation has committed.
    const partial = await fetch(files + "/" + fileId, { headers: headers("author") });
    assert.equal(partial.status, 200);
    const reader = partial.body.getReader();
    let received = (await reader.read()).value.length;
    assert.ok(received > 0 && received < bytes.length);
    await step("revoke", 200, "issuer");
    let interrupted = false;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        received += value.length;
      }
    } catch {
      interrupted = true;
    }
    assert.ok(interrupted && received < bytes.length);
    const audit = run(
      dir,
      "sqlite3",
      "-readonly",
      primary.env.DATABASE_URL,
      "select json_extract(event,'$.eventName'),json_extract(event,'$.metadata.writtenBytes') from kp_audit where json_extract(event,'$.metadata.fileId')='" +
        fileId +
        "' order by rowid",
    )
      .toString()
      .trim()
      .split("\n");
    assert.deepEqual(audit, [
      "SUBMISSION_FILE_UPLOADED|",
      "SUBMISSION_TRANSFER_STARTED|",
      "SUBMISSION_FILE_DOWNLOADED|" + bytes.length,
      "SUBMISSION_TRANSFER_STARTED|",
      "SUBMISSION_FILE_DOWNLOADED|" + bytes.length,
      "SUBMISSION_TRANSFER_STARTED|",
      "SUBMISSION_TRANSFER_INTERRUPTED|" + received,
    ]);
    console.log("Revocation stopped delivery at", received, "of", bytes.length, "bytes. Audit matches.");
    await getFile("author", 403);
    const history = await browser.newPage({ viewport: { width: 768, height: 900 } });
    try {
      await history.goto(primary.base + "/portal");
      await history
        .getByLabel("Application access token")
        .fill(primary.token("auditor", ["submission:read", "submission:audit"]));
      const open = (label) =>
        history.getByRole("button", { name: label, exact: true }).click({ timeout: 5000 });
      await open("Continue");
      await open("EX-01");
      const response = history.waitForResponse((r) => r.url().endsWith("/audit?view=timeline"));
      await open("Timeline");
      const timeline = await (await response).json();
      assert.ok(timeline.data.length >= audit.length);
      for (const row of timeline.data)
        assert.deepEqual(Object.keys(row).sort(), ["event", "time", "version"]);
      const events = timeline.data.map((row) => row.event);
      for (const name of [
        "SUBMISSION_REQUEST_ISSUE",
        "SUBMISSION_REQUEST_REVOKE",
        "SUBMISSION_TRANSFER_INTERRUPTED",
      ])
        assert.equal(events.filter((v) => v === name).length, 1);
      await history.getByText("Request revoke", { exact: true }).waitFor();
      const checkHistory = async (width) => {
        await history.setViewportSize({ width, height: width === 320 ? 740 : 900 });
        if (width === 320) await history.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        const panel = history.getByRole("dialog", { name: /Timeline/ });
        assert.equal(await panel.evaluate((p) => p.scrollWidth <= p.clientWidth), true);
        const inset = await panel
          .locator("p")
          .evaluate((p) => parseFloat(getComputedStyle(p).paddingInlineStart));
        assert.ok(inset >= 16, "Timeline status must align with event rows");
        if (process.env.KP_EVIDENCE)
          await history.screenshot({
            path: path.join(process.env.KP_EVIDENCE, "timeline-" + width + ".png"),
          });
      };
      await checkHistory(768);
      await checkHistory(320);
      await history.keyboard.press("Escape");
      await history.getByRole("button", { name: "Timeline", exact: true }).waitFor();

      console.log(
        "auditor timeline",
        events.length,
        "projected events, including revocation and interruption",
      );
    } finally {
      await history.close();
    }
    const second = await apply("EX-02", "commercial");
    activeRecord = second.submissionId;
    if (integrated) await api("GET", pathID, undefined, 403, "reviewer");
    const commercial = "submissions/" + second.submissionId;
    await api("PATCH", commercial + "/submit", {}, 200);
    await api("PATCH", commercial + "/complete", {}, 422, "reviewer");
    await api("PATCH", commercial, { signoff: "sponsor" }, 200);
    await api("PATCH", commercial + "/complete", {}, 200, "reviewer");
    await api("PATCH", commercial + "/deny", {}, 200, "decision", ["submission:*", "workflow:human"]);
    await api("PATCH", commercial + "/issue", {}, [403, 422, 409], "issuer", [
      "submission:*",
      "workflow:human",
    ]);
    for (const link of d.architecture.integrations) {
      const s = services.get(link.target);
      const expected = link.trigger === "create" ? ["EX-01", "EX-02"] : ["EX-01"];
      let records;
      for (let i = 0; i < 12; i++) {
        records = await s.request("GET", "receipts", undefined, 200, "observer", ["receipt:read"]);
        if (records.length === expected.length) break;
        await sleep(500);
      }
      assert.deepEqual(records.map((r) => r.reference).sort(), expected);
    }
    if(ordered){
      const l=d.architecture.integrations.find(l=>l.target==="alerts");
      const target=services.get(l.target);
      const principal="service:"+l.source+":"+l.id;
      const send=async(seq,ref,expected,overrides={})=>{
        const res=await fetch(target.base+l.path,{method:"POST",headers:{
          "Content-Type":"application/json",Authorization:"Bearer "+target.token(principal,[l.permission],{principalType:"service"}),
          "X-Kimepop-Source":l.source,"X-Kimepop-Integration":l.id,"X-Kimepop-Version":String(l.version),
          "X-Kimepop-Tenant":l.tenant,"X-Kimepop-Topic":l.topic,"X-Kimepop-Stream":"case_stream_test_001",
          "X-Kimepop-Sequence":String(seq),"Idempotency-Key":"record_delivery_id_"+seq,...overrides},
          body:JSON.stringify({reference:ref})});
        await res.body?.cancel();
        assert.equal(res.status,expected,"sequence "+seq);
      };
      await send(2,"EX-04",429);
      await send(1,"EX-03",403,{"X-Kimepop-Version":"1"});
      await send(1,"EX-03",401,{Authorization:"Bearer "+target.token(principal,[l.permission],{principalType:"service",iat:Math.floor(Date.now()/1000)-3600})});
      await send(1,"EX-03",201);
      await target.stop();await target.start();
      await send(1,"EX-03",200);
      await send(1,"EX-04",409);
      await send(2,"EX-04",201);
      await send(1,"EX-05",409,{"Idempotency-Key":"record_delivery_id_old"});
      const receipts=await target.request("GET","receipts",undefined,200,"observer",["receipt:read"]);
      assert.deepEqual(receipts.map(r=>r.reference).sort(),["EX-01","EX-03","EX-04"]);
      console.log("Ordered delivery recovered across restart, rejected gap, old version, expired identity, stale and conflicting events");
    }
    for (const { stop, cwd } of services.values()) {
      await stop();
      run(cwd, "go", "mod", "verify");
      run(cwd, "go", "build", "./...");
      run(cwd, "go", "vet", "./...");
      run(cwd, "go", "test", "-race", "-count=1", "./...");
    }
  },
);
