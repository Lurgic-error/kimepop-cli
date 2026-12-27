const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fixture = require("../fixtures/archive-operator.cjs");
const { browserType } = require("./fixture-engine.cjs");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

for (const runtime of ["go", "node"]) {
  test(
    runtime + " audit locks the reviewed receipt prefix once and verifies it after reload",
    {
      skip: !process.env.KIMEPOP_GUI_TEST_GO,
      timeout: 120000,
    },
    async (t) => {
      const storage = await fixture(t);
      const { seen, profile } = storage;
      let { root, stateDir } = storage;
      if (runtime === "node") {
        execFileSync(
          process.execPath,
          [require.resolve("../../bin/cli"), "new", "catalog", "--db", "sqlite"],
          {
            cwd: storage.temp,
            stdio: "pipe",
          },
        );
        root = path.join(storage.temp, "catalog");
        stateDir = path.join(process.env.KIMEPOP_GUI_HOME, digest(root));
      }
      const log = require("../../gui/activity")(stateDir, root);
      const event = { id: randomUUID(), description: "POST /synthetic" };
      log.append({ ...event, state: "pending" });
      log.append({ ...event, state: "complete", status: 201 });
      const approved = fs.readFileSync(path.join(stateDir, "console-activity.ndjson"));
      const { origin, put, head, until, kms } = profile;
      require("../../gui/settings").writeJSON(path.join(stateDir, "archive.json"), {
        origin,
        put,
        head,
        until,
        kms,
      });
      const server = await require("../../gui/server")({ port: 0, chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await browserType.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(12000);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const sends = [];
      page.on("request", (r) => {
        if (r.url().endsWith("/admin") && r.postDataJSON().action === "archive-submit")
          sends.push(r.postDataJSON().approval);
      });
      const send = async (action, name) => {
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.url().endsWith("/admin") && r.request().postDataJSON().action === action,
          ),
          button(name).press("Enter"),
        ]);
        assert.equal(response.status(), 200);
        const receipt = await response.json();
        assert.equal(receipt.approval, sends[0]);
        assert.equal(receipt.count, 2);
        assert.equal(receipt.bytes, approved.length);
        assert.equal(receipt.sha256, digest(approved));
        assert.doesNotMatch(JSON.stringify(receipt), /put=private|head=private|arn:aws/);
        return receipt;
      };
      await page.goto("http://127.0.0.1:" + server.address().port + "/");
      for (const name of ["Open project", "Choose folder…", "Console", "Audit log", "Review archive"])
        await button(name).first().click();
      const dialog = page.getByRole("dialog", { name: "Lock receipt archive" });
      await dialog.getByText(/Upload 2 receipts/).waitFor();
      assert.ok((await dialog.innerText()).includes(digest(approved)));
      await page.keyboard.press("Escape");
      assert.equal(seen.puts.length, 0);
      await button("Review archive").click();
      // Exercise both normal acknowledgement and loss of the first retention read.
      seen.valid = runtime === "go";
      const submitted = await send("archive-submit", "Lock 2 receipts");
      assert.equal(submitted.state, seen.valid ? "verified" : "unknown");
      if (seen.valid) assert.equal(submitted.version, seen.version);
      else await page.getByText(/Archive outcome unknown/).waitFor();
      assert.equal(seen.puts.length, 1);
      assert.ok(seen.puts[0].equals(approved));
      assert.equal(seen.checks, 1);
      log.append({ id: randomUUID(), description: "GET /later", state: "complete" });
      await page.reload();
      const check = seen.valid ? "Verify retention" : "Check status";
      seen.valid = true;
      const confirmed = await send("archive-verify", check);
      assert.equal(confirmed.state, "verified");
      assert.equal(confirmed.version, seen.version);
      const message = page.getByText("Verified retention for 2 receipts · Version " + seen.version, {
        exact: true,
      });
      await message.waitFor();
      await page.reload();
      await message.waitFor();
      assert.equal(await button("Review archive").count(), 0);
      assert.equal(seen.checks, 2);
      assert.equal(seen.headers, true);
      assert.equal(sends.length, 1);
      assert.equal(seen.puts.length, 1);
      assert.equal(log.entries().list.length, 3);
      assert.doesNotMatch(await page.locator("body").innerText(), /put=private|head=private|arn:aws/);
    },
  );
}
