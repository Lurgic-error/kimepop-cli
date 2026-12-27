const { chromium } = require("playwright");
const { writeFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const postgres = require("../fixtures/private-postgres.cjs");
const { fixture } = require("../fixtures/database-review.cjs");
const gui = require("../../gui/server");

// Each request reaches the real builder and PostgreSQL. Only the delivery
// of one already-completed response is delayed by the browser.
test(
  "connection evidence follows the selected profile across late successes, failures and concurrent checks",
  {
    skip: !process.env.KP_PRIVATE_PG_BIN || !process.env.KIMEPOP_GO,
  },
  async (t) => {
    const pg = await postgres(t);
    const { root } = fixture(t);
    const env = "Project environment",
      saved = "QA reader";
    const one = "kp_switch_one",
      two = "kp_switch_two";
    await pg.sql("CREATE DATABASE kp_switch_one");
    await pg.sql("CREATE DATABASE kp_switch_two");
    writeFileSync(path.join(root, ".env"), "DATABASE_URL=" + pg.uri(one, "kp_reader") + "\n", {
      mode: 0o600,
    });
    const home = process.env.KIMEPOP_GUI_HOME;
    process.env.KIMEPOP_GUI_HOME = path.join(path.dirname(root), "private");
    t.after(() => {
      if (home === undefined) delete process.env.KIMEPOP_GUI_HOME;
      else process.env.KIMEPOP_GUI_HOME = home;
    });
    const server = await gui({ port: "0", chooseFolder: async () => root });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1120, height: 820 }, colorScheme: "dark" });
    page.setDefaultTimeout(25000);
    const errors = [],
      checks = [];
    page.on("pageerror", (e) => errors.push(e.name));
    page.on("response", (response) => {
      if (response.url().endsWith("/database"))
        checks.push(
          response
            .text()
            .then((text) =>
              assert.equal(
                /kp_reader|postgres:\/\//i.test(text),
                false,
                "Profile responses must not expose credentials",
              ),
            ),
        );
    });
    const button = (name, zone = page) => zone.getByRole("button", { name, exact: true }).first();
    const click = (name) => button(name).click();
    const facts = page.locator(".db-facts");
    const connection = facts.locator(".db-fact").filter({ hasText: "Connection test" });
    const apply = facts.locator(".db-fact").filter({ hasText: "Apply permission" });
    const exact = (name, zone = facts) => zone.getByText(name, { exact: true });
    const shot = async (name) => {
      if (process.env.KP_EVIDENCE)
        await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "connection-" + name + ".png") });
    };
    const activate = async (name) => {
      await button("Activate", page.locator(".data-row").filter({ has: exact(name, page) })).click();
      await click("Activate connection");
      await exact(name).waitFor();
      await exact("Untested").waitFor();
    };
    const delay = async (name, ok) => {
      // Let Chromium complete the real request, including the body. Hold
      // only the promise seen by the UI. Replaying the response through a
      // Playwright route can also stall the nested read after a 422.
      const gate = await page.evaluateHandle(() => {
        let ready, release;
        const approved = new Promise(resolve => { ready = resolve; });
        const held = new Promise(resolve => { release = resolve; });
        const original = window.fetch;
        window.fetch = async (url, init) => {
          if (url !== "/database" || JSON.parse(init.body).action !== "test")
            return original(url, init);
          window.fetch = original;
          try {
            const response = await original(url, init);
            await response.clone().arrayBuffer();
            ready(response.ok);
            await held;
            return response;
          } catch (error) {
            ready(null);
            throw error;
          }
        };
        return { approved, release };
      });
      const trigger = button("Test " + name);
      await trigger.click();
      assert.equal(await gate.evaluate(({ approved }) => approved), ok);
      await exact("Testing…").waitFor();
      assert.equal(await button("Test again").isDisabled(), true);
      return async () => {
        await gate.evaluate(({ release }) => release());
        await gate.dispose();
        // Activation can replace the row while the response is held. Follow
        // its accessible name and wait for the current control and facts.
        // A rejected active check also reads the classified outcome.
        await trigger.and(page.locator("button:enabled")).waitFor();
        await exact("Testing…").waitFor({ state: "hidden" });
      };
    };
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await click("Open project");
    await click("Choose folder…");
    await click("Console");
    await click("Database connections");
    await click("Add connection");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Connection name").fill(saved);
    await dialog.getByLabel("Connection URL").fill(pg.uri(two, "kp_reader"));
    await click("Test and activate");
    await exact(saved).waitFor();
    await activate(env);

    const success = await delay(env, true);
    await shot("late-start");
    await activate(saved);
    await success();
    await exact(two).waitFor();
    assert.equal(await exact("Untested").count(), 1);
    assert.equal(await exact("Connected to " + one, page).count(), 0);
    await shot("late-success");
    await click("Test " + saved);
    await exact("Reachable").waitFor();
    await pg.sql("REVOKE CONNECT ON DATABASE kp_switch_two FROM PUBLIC");
    const rejected = await delay(saved, false);
    await activate(env);
    await click("Test " + env);
    await exact("Reachable").waitFor();
    await rejected();
    await exact(one).waitFor();
    assert.equal(await exact("Reachable").count(), 1);
    assert.equal((await page.locator("main [role=alert]").allTextContents()).join(""), "");
    await shot("late-error");

    await pg.sql("GRANT CONNECT ON DATABASE kp_switch_two TO kp_reader");
    const concurrent = await delay(env, true);
    await click("Test " + saved);
    await page
      .getByText(new RegExp("Connected to " + two))
      .first()
      .waitFor();
    await concurrent();
    assert.equal(
      await exact("Reachable").count(),
      1,
      "A concurrent test on another row must never strand the selected profile in Testing",
    );
    await exact(one).waitFor();
    await shot("parallel");
    assert.equal(await button("Test again").isEnabled(), true);
    await pg.sql("REVOKE CONNECT ON DATABASE kp_switch_one FROM PUBLIC");
    const concurrentFailure = await delay(env, false);
    await click("Test " + saved);
    await page
      .getByText(new RegExp("Connected to " + two))
      .first()
      .waitFor();
    await concurrentFailure();
    await exact(one).waitFor();
    assert.equal(
      await exact("Insufficient permission", connection).count(),
      1,
      "Show the checked reason in the selected profile before navigating away",
    );
    assert.match(await facts.innerText(), /Last successful test/);
    assert.equal((await page.locator("main [role=alert]").allTextContents()).join(""), "");
    await shot("parallel-rejected");
    await page.reload();
    await exact(env).waitFor();
    await exact(one).waitFor();
    assert.doesNotMatch(await facts.innerText(), /Testing|kp_switch_two/);
    await exact("Insufficient permission", connection).waitFor();
    await pg.sql("GRANT CONNECT ON DATABASE kp_switch_one TO kp_reader");
    await click("Test again");
    await exact("Reachable").waitFor();
    assert.equal(await exact("Insufficient permission", connection).count(), 0);
    assert.equal(
      await exact("Insufficient permission", apply).count(),
      1,
      "CONNECT grants no migration authority",
    );
    await shot("recovered");
    await Promise.all(checks);
    assert.deepEqual(errors, []);
  },
);
