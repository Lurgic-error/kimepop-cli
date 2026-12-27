const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

for (const runtime of ["go", "node"])
  for (const changed of [false, true]) {
    test(
      runtime +
        " initialization " +
        (changed
          ? "preserves the old review when the project changes during reload"
          : "finishes refreshing the source before offering setup"),
      { timeout: 120000 },
      async (t) => {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), "kp-initialize-"));
        const root = path.join(folder, "inventory");
        const before = { ...process.env };
        t.after(() => {
          process.env = before;
          fs.rmSync(folder, { recursive: true, force: true });
        });
        Object.assign(process.env, {
          KIMEPOP_GUI_HOME: path.join(folder, "state"),
          DATABASE_URL: path.join(root, "app.db"),
          DB_DRIVER: "sqlite",
          NODE_ENV: "test",
        });
        const command =
          runtime === "go"
            ? [process.env.KIMEPOP_GO || "kimepop-go"]
            : [process.execPath, require.resolve("../../bin/cli")];
        const run = (cwd, ...args) =>
          execFileSync(command[0], [...command.slice(1), ...args], { cwd, stdio: "pipe" });
        run(folder, "new", "inventory", "--db", "sqlite");
        run(root, "m", "product", "-f", "name:string!");
        const server = await gui({ port: "0", chooseFolder: async () => root });
        t.after(() => server.close());
        const origin = "http://127.0.0.1:" + server.address().port;
        const request = async (route, body, session) => {
          const r = await fetch(origin + route, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: origin,
              "X-Kimepop-Session": session || "",
            },
            body: JSON.stringify(body),
          });
          assert.equal(r.status, 200);
          return r.json();
        };
        const { session } = await request("/choose", {});
        const browser = await browserType.launch();
        t.after(() => browser.close());
        const page = await browser.newPage({
          viewport: { width: 768, height: 760 },
          reducedMotion: "reduce",
        });
        page.setDefaultTimeout(15000);
        const button = (name) => page.getByRole("button", { name, exact: true }).last();
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.name));
        await page.goto(origin + "/?view=migrations#project=" + session);
        await button("Initialize database").click();
        await button("Initialize app.db").waitFor();
        let signal,
          release,
          commits = 0;
        const waiting = new Promise((resolve) => (signal = resolve)),
          resume = new Promise((resolve) => (release = resolve));
        page.on("request", (r) => {
          if (r.url().endsWith("/database") && r.postDataJSON().action === "commit") commits++;
        });
        await page.route(
          "**/project",
          async (route) => {
            signal();
            await resume;
            if (changed) fs.appendFileSync(path.join(root, "README.md"), "\nOperator added this note.\n");
            await route.continue();
          },
          { times: 1 },
        );
        const dispatch = button("Initialize app.db").click();
        await waiting;
        try {
          assert.ok(fs.statSync(path.join(root, "app.db")).size > 0);
          if (!changed)
            assert.equal(
              await page.getByText("Database initialized", { exact: true }).count(),
              0,
              "Do not leave the saved revision behind the success message",
            );
        } finally {
          release();
        }
        await dispatch;
        if (changed) {
          await page.getByText(/Database initialized.+project changed/i).waitFor();
          await button("Reload project").click();
          await button("Review schema").waitFor();
          assert.match(fs.readFileSync(path.join(root, "README.md"), "utf8"), /Operator added this note/);
        } else {
          await page.getByText("Database initialized", { exact: true }).waitFor();
          await button("Continue setup").click();
          await page.getByRole("list", { name: "Setup checklist" }).waitFor();
          assert.equal(new URL(page.url()).searchParams.get("view"), "setup");
          assert.match(await page.locator(".setup-guide").innerText(), /Database tables\s+Found/);
        }
        assert.equal(commits, 1);
        assert.deepEqual(errors, []);
      },
    );
  }
