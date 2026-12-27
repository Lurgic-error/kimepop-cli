// Two callers have identical permissions. Only the assigned person in the
// record's organization may read it. This is project policy, not a global role.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const jwt = require("jsonwebtoken");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

async function scopedProject(t, runtime, upgrade) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-studio-scope-")));
  const root = path.join(dir, "helpdesk");
  const before = process.env;
  process.env = Object.fromEntries(
    Object.entries(before).filter(([key]) =>
      /^(HOME|PATH|USER|TMPDIR|GOMAXPROCS|GOCACHE|GOFLAGS|GOMODCACHE|GOPROXY|NODE_PATH|KIMEPOP_GO|PLAYWRIGHT_BROWSERS_PATH)$/.test(
        key,
      ),
    ),
  );
  const signing = randomBytes(40).toString("hex");
  Object.assign(process.env, {
    KIMEPOP_GUI_HOME: path.join(dir, "console"),
    APP_ENV: "test",
    NODE_ENV: "test",
    AUTH_MODE: "jwt",
    JWT_ISSUER: "desk",
    JWT_AUDIENCE: "tickets",
    JWT_SECRET: signing,
    KIMEPOP_TENANT_MODE: "isolated",
    TENANT_ID: "north",
    SERVICE_PURPOSE: "support",
    DB_DRIVER: "sqlite",
    DATABASE_URL: path.join(dir, "fixture.db"),
    LOG_LEVEL: "silent",
  });
  let browser, server, session, revision, running;
  t.after(async () => {
    try {
      await browser?.close();
      if (running) await manage("stop");
    } finally {
      if (server) {
        server.close();
        await once(server, "close");
      }
      process.env = before;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  const go = runtime === "go";
  const cli = go
    ? [process.env.KIMEPOP_GO || "kimepop-go"]
    : [process.execPath, require.resolve("../../bin/cli")];
  const run = (...args) =>
    execFileSync(cli[0], [...cli.slice(1), ...args], {
      cwd: args[0] === "new" ? dir : root,
      timeout: 120000,
      stdio: "pipe",
    });
  run("new", "helpdesk", "--db", "sqlite");
  const actor = { organizationId: { type: "string" } };
  if (go) {
    const config = path.join(root, "kimepop.json");
    fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config)), actor }));
  } else {
    fs.writeFileSync(
      path.join(root, "kimepop.config.js"),
      "module.exports = " + JSON.stringify({ actor }) + ";\n",
    );
  }
  run("m", "ticket", "-f", "name:string!,assignee:string!,company:string!");
  if (go) {
    const file = path.join(root, "internal/modules/ticket/ticket.spec.json");
    const spec = JSON.parse(fs.readFileSync(file));
    spec.accessRules = [
      {
        name: "assigned",
        effect: "allow",
        actions: ["find", "create", "update"],
        match: { assignee: "userId", company: "organizationId" },
      },
    ];
    fs.writeFileSync(file, JSON.stringify(spec));
  } else {
    // Keep the generated use cases, including list, exactly as emitted.
    const file = path.join(root, "src/modules/ticket/policies/ticket.policy.js");
    const source = fs.readFileSync(file, "utf8");
    const authored = source.replace(
      /return true; \/\/ kimepop:policy-stub.*/,
      "return Boolean(actor?.userId && actor?.organizationId && ticket.assignee === actor.userId && ticket.company === actor.organizationId);",
    );
    assert.notEqual(source, authored);
    fs.writeFileSync(file, authored);
    if (upgrade) {
      // Reproduce the shipped list implementation alongside an authored rule.
      const list = path.join(root, "src/modules/ticket/use-cases/listTickets.js");
      const current = fs.readFileSync(list, "utf8");
      const legacy = fs
        .readFileSync(
          path.join(__dirname, "../fixtures/project-3.2.0/src/modules/project/use-cases/listProjects.js"),
          "utf8",
        )
        .replaceAll("Project", "Ticket")
        .replaceAll("project", "ticket");
      fs.writeFileSync(list, legacy);
      assert.match(run("upgrade", "--dry-run").toString(), /use-cases-scope-list/);
      assert.equal(fs.readFileSync(list, "utf8"), legacy);
      run("upgrade", "--allow-dirty");
      assert.equal(fs.readFileSync(list, "utf8"), current);
      assert.equal(fs.readFileSync(file, "utf8"), authored);
    }
  }
  run("generate");
  run("migrate", "create", "baseline");
  run("migrate", "apply");
  const capture = t.mock.method(console, "log", (message) => {
    const match = String(message).match(/#project=([a-f0-9-]+)/);
    if (match) session = match[1];
  });
  server = await gui({ port: 0, project: root });
  capture.mock.restore();
  assert.ok(session);
  const origin = "http://127.0.0.1:" + server.address().port;
  const call = async (route, action, args = {}) => {
    const res = await fetch(origin + "/" + route, {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-kimepop-session": session },
      body: JSON.stringify({ action, revision, ...args }),
    });
    assert.equal(res.status, 200, route + " " + (action || ""));
    return res.json();
  };
  async function manage(action) {
    const id = randomUUID();
    await call("operations", action, { id, confirmed: true });
    for (let attempt = 0; attempt < 1200; attempt++) {
      const state = await call("operations", "status");
      const job = state.runs.find((r) => r.id === id);
      if (job?.finished) {
        assert.equal(job.status, "Passed", action);
        return state.server.origin;
      }
      await delay(100);
    }
    throw Error("Service operation timed out");
  }
  revision = (await call("project")).revision;
  const base = (await manage("start")) + "/api/v1/tickets";
  running = true;
  const issue = (userId, scope = {}) =>
    jwt.sign(
      {
        userId,
        organizationId: "studio",
        tenant: "north",
        purpose: "support",
        permissions: ["ticket:create", "ticket:read", "ticket:update"],
        ...scope,
      },
      signing,
      { issuer: "desk", audience: "tickets", expiresIn: "10m" },
    );
  const owner = issue("owner");
  const peer = issue("peer");
  const privateValues = [signing, owner, peer];
  const create = async (name, userId, company = "studio") => {
    const res = await fetch(base, {
      method: "POST",
      headers: {
        authorization: "Bearer " + issue(userId, { organizationId: company }),
        "content-type": "application/json",
      },
      body: JSON.stringify({ name, assignee: userId, company }),
    });
    assert.equal(res.status, 201, "seed assigned ticket");
    const id = (await res.json()).data.ticketId;
    assert.ok(id);
    privateValues.push(name, id);
    return id;
  };
  const ownerId = await create("A fixture", "owner");
  const firstPeer = await create("B fixture", "peer");
  await create("C fixture", "owner");
  const lastPeer = await create("D fixture", "peer");
  await create("E fixture", "peer", "another");
  await call("admin", "bearer", { token: owner });
  const { archiveScope } = await call("admin", "describe");
  const library = () => call("admin", "studio", { operation: "library", archiveScope });
  browser = await browserType.launch();
  const page = await browser.newPage({
    viewport: { width: 1440, height: 940 },
    colorScheme: go ? "light" : "dark",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(12000);
  const open = async (suffix, method = "GET") => {
    // Each direct link must start a new document. A repeated fragment URL
    // can keep the preceding request, disclosure and credential selection.
    await page.goto("about:blank");
    const target = new URLSearchParams({
      view: "api",
      module: "ticket",
      endpoint: method + " /api/v1/tickets" + suffix,
    });
    await page.goto(origin + "/?" + target + "#project=" + session).catch(() => {
      throw Error("Could not open the signed-in test console");
    });
  };
  return { page, open, ownerId, firstPeer, lastPeer, peer, issue, library, privateValues, session };
}

for (const [runtime, upgrade] of [
  ["node", false],
  ["go", false],
  ["node", true],
])
  test(
    runtime +
      (upgrade ? " upgraded" : "") +
      " API Studio restricts equal-grant callers to assigned records in their organization",
    async (t) => {
      const { page, open, ownerId, firstPeer, lastPeer, peer, issue, library, privateValues, session } =
        await scopedProject(t, runtime, upgrade);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      const dialog = page.locator("dialog[open]").last();
      const button = (name, where = page) => where.getByRole("button", { name, exact: true }).last();
      const field = (name, where = page) => where.getByLabel(name, { exact: true }).last();
      const temporary = async () => {
        await button("Request options").click();
        await button("Authentication · Current session").press("Enter");
        await page.getByRole("option", { name: "Temporary bearer", exact: true }).click();
      };
      const detail = "/{ticketId}";
      // The same actor and grant should fail when exactly one scope claim changes.
      for (const [change, status] of [
        [{ tenant: "south" }, 401],
        [{ purpose: "sales" }, 401],
        [{ organizationId: "another" }, 403],
      ]) {
        await open(detail);
        await field("ticketId").fill(ownerId);
        await temporary();
        const token = issue("owner", change);
        privateValues.push(token);
        await field("Temporary bearer")
          .fill(token)
          .catch(() => {
            throw Error("Could not set the temporary credential");
          });
        await button("Send request").click();
        await page.getByRole("heading", { name: "HTTP " + status, exact: true }).waitFor();
        const result = await page.locator(".adm-code").last().innerText();
        assert.ok(!result.includes(ownerId) && JSON.parse(result).data == null, "A denied read returned data");
      }
      // Both supplied together are invalid. Check the actual service response,
      // then keep using the lookup in a saved request with the corrected input.
      await open("/lookup");
      await field("Query parameters").fill("ids=" + ownerId + "&q=A");
      await button("Send request").click();
      await page.getByRole("heading", { name: "HTTP 400", exact: true }).waitFor();
      const invalid = JSON.parse(await page.locator(".adm-code").last().innerText());
      assert.ok(invalid.data == null && invalid.error?.code === "VALIDATION_ERROR");
      async function save(name, spec) {
        await open(spec.suffix || "");
        if (spec.id) await field("ticketId").fill("{{" + spec.id + "}}");
        if (spec.query) await field("Query parameters").fill(spec.query);
        if (!spec.session) await temporary();
        await button("Save request").click();
        await field("Request name", dialog).fill(name);
        await field("Collection name", dialog).fill("Assigned records");
        await dialog.getByRole("button", { name: /^Response check ·/ }).click();
        const check = spec.size ? "Array length" : spec.variable ? "Exact value" : "Error without data";
        await page.getByRole("option", { name: check, exact: true }).click();
        if (spec.variable) {
          await field("Response path", dialog).fill(spec.path);
          await field("Expected variable", dialog).fill(spec.variable);
        }
        await button("Save request", dialog).click();
        await button("Run collection").waitFor();
      }
      const own = { suffix: detail, id: "mine", session: true, path: "data.ticketId", variable: "mine" };
      await save("Owner sees own record", own);
      await save("Peer cannot see owner record", { suffix: detail, id: "mine" });
      await save("Peer sees own record", {
        suffix: detail,
        id: "theirs",
        path: "data.ticketId",
        variable: "theirs",
      });
      const lookup = { suffix: "/lookup", query: "ids={{both}}" };
      await save("Peer lookup", { ...lookup, path: "data.0.id", variable: "theirs" });
      await save("Peer lookup count", { ...lookup, path: "data", size: true, variable: "one" });
      const list = { query: "sort={{order}}&limit={{limit}}&page={{page}}", path: "data.0.ticketId" };
      await save("Scoped first page", { ...list, variable: "theirs" });
      const second = { ...list, query: list.query.replace("{{page}}", "{{second}}") };
      await save("Scoped second page", { ...second, variable: "last" });
      await save("Scoped count", { ...list, path: "meta.total", variable: "count" });
      await save("Scoped page count", { ...list, path: "meta.pages", variable: "count" });
      await save("Last visible page", { ...second, path: "meta.hasNext", variable: "noMore" });
      await save("No hidden third page", {
        ...list,
        query: list.query.replace("{{page}}", "{{third}}"),
        path: "data",
        size: true,
        variable: "zero",
      });
      const vars = {
        mine: ownerId,
        theirs: firstPeer,
        last: lastPeer,
        both: ownerId + "," + firstPeer,
        count: 2,
        order: "name",
        limit: 1,
        page: 1,
        second: 2,
        third: 3,
        one: 1,
        zero: 0,
        noMore: false,
      };
      await button("Run collection").click();
      await field("Run variables", dialog).fill(JSON.stringify(vars));
      await field("Temporary bearer", dialog)
        .fill(peer)
        .catch(() => {
          throw Error("Could not set the temporary credential");
        });
      await button("Run checks", dialog).click();
      await button("View report").waitFor();
      const data = await library();
      const run = data.history[0];
      assert.deepEqual(
        run.results.map((r) => [r.name, r.status, r.reason]),
        data.requests.map((r, index) => [r.name, index === 1 ? 403 : 200, "passed"]),
      );
      assert.equal(run.results.length, 11);
      await button("View report").click();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        button("Download report", dialog).click(),
      ]);
      const report = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
      assert.deepEqual(report, run);
      // Review two attempts against the same version. Only the first can
      // commit. Read the record back through the console to prove the result.
      for (const [name, status] of [
        ["A accepted", 200],
        ["A stale", 409],
      ]) {
        privateValues.push(name);
        await open(detail, "PATCH");
        await field("ticketId").fill(ownerId);
        await field("JSON body").fill(JSON.stringify({ name, version: 1 }));
        await button("Send request").click();
        assert.ok((await dialog.innerText()).includes(ownerId));
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.url().endsWith("/admin") && r.request().postDataJSON()?.action === "call",
          ),
          button("Send PATCH", dialog).click(),
        ]);
        const { status: actual, state, body } = await response.json();
        assert.equal(actual, status);
        if (status === 409) {
          assert.equal(state, "rejected");
          assert.ok(body?.data == null && body?.error?.code === "CONFLICT");
          await page.getByText(/HTTP 409 · Conflict\. Reload the saved version/).waitFor();
          assert.equal(JSON.parse(await field("JSON body").inputValue()).name, name);
        } else {
          assert.equal(state, "complete");
          await page.getByRole("heading", { name: "HTTP 200", exact: true }).waitFor();
          const result = JSON.parse(await page.locator(".adm-code").last().innerText());
          assert.ok(result.data?.version === 2 && result.data.name === name);
        }
      }
      await open(detail);
      await field("ticketId").fill(ownerId);
      await button("Send request").click();
      await page.getByRole("heading", { name: "HTTP 200", exact: true }).waitFor();
      const saved = JSON.parse(await page.locator(".adm-code").last().innerText()).data;
      assert.ok(saved.ticketId === ownerId && saved.name === "A accepted" && saved.version === 2);
      const [local, tab] = await page.evaluate(() => [
        JSON.stringify(localStorage),
        JSON.stringify(sessionStorage),
      ]);
      const evidence = JSON.stringify([data, report]);
      assert.ok(!evidence.includes(session) && !local.includes(session), "A project session escaped its tab");
      for (const [index, value] of privateValues.entries()) {
        for (const [where, snapshot] of Object.entries({ evidence, local, tab }))
          assert.ok(
            !snapshot.includes(value),
            "A private test value (" + index + ") escaped the request into " + where,
          );
      }
      assert.deepEqual(errors, []);
    },
  );
