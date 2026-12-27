// Opt in to the local tag + private MongoDB rehearsal. The only network
// addresses are ephemeral listeners and the test's own loopback replica.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const path = require("node:path");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright");
const { MongoClient } = require("mongoose").mongo;
const database = require("../fixtures/workflow-database.cjs");
const { edition, releases, marker, sourceTree, recover } = require("./version-fixture.cjs");

async function roles(uri) {
  const client = await MongoClient.connect(uri);
  try {
    const { authInfo } = await client.db().command({ connectionStatus: 1 });
    return Object.fromEntries(authInfo.authenticatedUserRoles.map((role) => [role.db, role.role]));
  } finally {
    await client.close();
  }
}

test("the ordinary MongoDB fixture has one database and no restore account", async (t) => {
  const db = await database(t, "mongodb", "node");
  assert.equal(db.recovery, undefined);
  assert.deepEqual(await roles(db.uri()), { kp_workflow: "dbOwner" });
});

// Boot the genuine archived or upgraded project unchanged. Do not retain its
// stdout or stderr, or expose a test account in the browser.
async function visit(root, uri, check) {
  const secret = randomBytes(48).toString("hex");
  const child = spawn(
    process.execPath,
    [
      "-e",
      `(async () => {
    await require("./src/db").connectDatabase();
    const server = require("./src/app").createApp().listen(0, "127.0.0.1", () => {
      process.send({port: server.address().port});
    });
  })().catch(() => process.exit(2))`,
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        AUTH_MODE: "jwt",
        JWT_SECRET: secret,
        HOST: "127.0.0.1",
        PORT: "0",
        DB_DRIVER: "mongodb",
        MONGO_URI: uri,
        APP_ENV: "development",
        LOG_LEVEL: "silent",
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    },
  );
  const exited = once(child, "close");
  const timer = setTimeout(() => child.kill(), 50000);
  try {
    const ready = await Promise.race([once(child, "message").then(([m]) => m), exited.then(() => null)]);
    assert.ok(
      Number.isInteger(ready?.port) && ready.port > 0 && ready.port <= 65535,
      "Generated MongoDB service did not start",
    );
    const token = require("jsonwebtoken").sign(
      {
        userId: "000000000000000000000001",
        permissions: ["ticket:*"],
      },
      secret,
      { expiresIn: "2m" },
    );
    const request = async (method, route = "", body, allowed = true) => {
      const res = await fetch("http://127.0.0.1:" + ready.port + "/api/v1/tickets" + route, {
        method,
        headers: { ...(allowed && { authorization: "Bearer " + token }), "content-type": "application/json" },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
        redirect: "error",
      });
      assert.equal(
        res.status,
        allowed ? (method === "POST" ? 201 : 200) : 401,
        "Generated " + method + " ticket",
      );
      return (await res.json()).data;
    };
    await request("GET", "", null, false);
    return await check(request);
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }
}

for (const tag of Object.keys(releases)) {
  test(
    tag + " archived service, browser upgrade, native backup and independent MongoDB recovery",
    {
      timeout: 330000,
    },
    async (t) => {
      const evidence = process.env.KP_EVIDENCE;
      const target = "kp_workflow_copy";
      const db = await database(t, "mongodb", "node", { restore: true });
      assert.equal(db.recovery, target, "A private copy needs its own scoped restore target");
      assert.deepEqual(await roles(db.uri()), { kp_workflow: "dbOwner" });
      assert.deepEqual(await roles(db.copyURI), { [target]: "dbOwner" });
      assert.deepEqual(await roles(db.restoreURI), { kp_workflow: "read", [target]: "dbOwner" });
      const app = await edition(t, tag, { MONGO_URI: db.restoreURI, DB_DRIVER: "mongodb" });
      await app.open();
      const session = app.session();
      const client = await MongoClient.connect(db.restoreURI);
      t.after(() => client.close());
      // The historical event bus schedules its audit after the ticket write.
      // Check that exact ticket before shutting down the service, never repeat the POST.
      async function postTicket(ask, data) {
        const ticket = await ask("POST", "", data);
        assert.ok(ticket.ticketId);
        const logs = client.db("kp_workflow").collection("auditlogs");
        const start = performance.now();
        let observed = false;
        do {
          if (
            await logs.findOne({ entityId: ticket.ticketId }, { projection: { _id: 1 }, maxTimeMS: 1000 })
          ) {
            observed = true;
            break;
          }
          await delay(50);
        } while (performance.now() - start < 10000);
        assert.ok(observed, "The ticket audit must be stored before shutting down the service");
        t.diagnostic(tag + " observed ticket audit after " + Math.round(performance.now() - start) + " ms");
        return ticket;
      }
      const created = await visit(app.root, db.uri(), (ask) =>
        postTicket(ask, { title: "First", rating: 4 }),
      );
      const documents = async (database) => {
        const store = client.db(database);
        const value = {};
        for (const name of ["tickets", "auditlogs"])
          value[name] = await store.collection(name).find({}).sort({ _id: 1 }).toArray();
        return value;
      };
      const saved = await documents("kp_workflow");
      assert.equal(saved.tickets.length, 1);
      assert.ok(saved.auditlogs.length > 0);
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(30000);
      const bad = [];
      page.on("pageerror", (e) => bad.push(e.name));
      const open = (view) => page.goto(app.origin + "/?view=" + view + "#project=" + session);
      const btn = (name) => page.getByRole("button", { name, exact: true }).first();
      const text = (value) => page.getByText(value).first();
      const checked = async (screen) => {
        const content = await page.locator("body").innerText();
        for (const hidden of [
          marker,
          new URL(db.restoreURI).password,
          new URL(db.uri()).password,
          created.ticketId,
        ])
          assert.ok(
            !content.includes(hidden),
            "The review must withhold source text, row IDs and credentials",
          );
        assert.deepEqual(
          await page.evaluate(() => {
            const elements = document.querySelectorAll(
              "body,dialog[open],dialog[open] footer,dialog[open] button",
            );
            return [...elements]
              .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
              .map((el) => el.localName);
          }),
          [],
          screen + " fits the viewport",
        );
        if (evidence) await page.screenshot({ path: path.join(evidence, tag + "-" + screen + ".png") });
      };
      await open("backups");
      await btn("Create backup").click();
      await btn("Back up kp_workflow").click();
      await text("Backup verified").waitFor();
      const history = (await app.request("/database", { action: "read" })).history;
      assert.equal(history.length, 1);
      assert.equal(history[0].status, "complete");
      await checked("backup");
      await open("fields&module=ticket");
      await btn("Project tools").click();
      await btn("Upgrade framework").press("Enter");
      await btn("Apply changes").waitFor({ timeout: 90000 });
      assert.deepEqual(sourceTree(app.root), app.before);
      await checked("upgrade");
      const finished = page.waitForResponse((r) => r.url() === app.origin + "/apply", { timeout: 90000 });
      await btn("Apply changes").click();
      const applied = await (await finished).json();
      assert.equal(applied.state, "saved");
      await btn("Done").click();
      app.verifyAuthored();
      assert.deepEqual(await documents("kp_workflow"), saved);
      const recovery = recover(app, applied.backup, app.before);
      await visit(app.root, db.uri(), async (ask) => {
        const earlier = await ask("GET", "/" + created.ticketId);
        assert.equal(earlier.title, "First");
        assert.equal(earlier.rating, 4);
        const second = await postTicket(ask, { title: "Second", rating: 2 });
        assert.ok(second.ticketId && second.ticketId !== created.ticketId);
      });
      const current = await documents("kp_workflow");
      assert.equal(current.tickets.length, 2);
      assert.ok(current.auditlogs.length > saved.auditlogs.length);
      await open("backups");
      await btn("Restore copy").click();
      const input = page.getByLabel("New database name", { exact: true });
      await input.fill("kp_workflow");
      await btn("Review restore").click();
      await text(/unused database name|different.*name|Review unavailable/i).waitFor();
      await input.fill(target);
      await btn("Review restore").click();
      await btn("Restore " + target).waitFor();
      assert.ok(await text(/Migration history not verified/).isVisible());
      await page.emulateMedia({ colorScheme: "dark" });
      await page.setViewportSize({ width: 768, height: 820 });
      await checked("restore");
      await btn("Restore " + target).press("Enter");
      await text(/Restored kp_workflow_copy/).waitFor({ timeout: 90000 });
      await btn("Check copy").click();
      await text("No migration files").waitFor();
      assert.ok(
        await text("Older releases may have no migration files.").isVisible(),
        "Check copy must distinguish releases without migration files from a missing checkout",
      );
      await checked("verified");
      await page.setViewportSize({ width: 320, height: 860 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await btn("Check again").press("Enter");
      await text("No migration files").waitFor();
      await checked("narrow");
      await page.keyboard.press("Escape");
      await page.locator("dialog[open]").waitFor({ state: "hidden" });
      assert.ok(await btn("Check copy").evaluate((button) => document.activeElement === button));
      assert.deepEqual(await documents(target), saved);
      assert.deepEqual(await documents("kp_workflow"), current);
      const latest = await app.request("/database", { action: "read" });
      assert.equal(latest.active, "");
      assert.equal(latest.history.length, 2);
      assert.equal(latest.history[0].backup, history[0].id);
      await visit(recovery, db.copyURI, async (ask) => {
        const ticket = await ask("GET", "/" + created.ticketId);
        assert.equal(ticket.title, "First");
        assert.equal(ticket.rating, 4);
      });
      assert.deepEqual(await documents("kp_workflow"), current);
      assert.deepEqual(bad, []);
      t.diagnostic(tag + " primary kept both tickets · copy kept the original ticket and full audit");
    },
  );
}
