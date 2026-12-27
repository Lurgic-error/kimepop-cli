// One project, two isolated deployments in the same tab. Exercise both
// private receipt stores, including a lost reply after the database commit.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { randomBytes } = require("node:crypto");
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const gui = require("../../gui/server");
const network = process.env.KP_TENANT_FIXTURE === "1";
const cases = network
  ? [
      ["go", "mysql"],
      ["go", "mongodb"],
      ["node", "mysql"],
      ["node", "postgres"],
    ]
  : [
      ["node", "sqlite"],
      ["go", "sqlite"],
    ];
for (const [runtime, driver] of cases)
  test(
    runtime + " " + driver + " isolates index reviews, source and receipts",
    { timeout: 120000 },
    async (t) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-tenant-index-"));
      const root = path.join(tmp, "catalog");
      const before = { ...process.env };
      process.env.KIMEPOP_GUI_HOME = path.join(tmp, "private");
      process.env.DATABASE_URL = path.join(root, "wrong.db");
      t.after(() => {
        for (const key of ["KIMEPOP_GUI_HOME", "DATABASE_URL"])
          if (before[key] === undefined) delete process.env[key];
          else process.env[key] = before[key];
        fs.rmSync(tmp, { recursive: true, force: true });
      });
      const cli =
        runtime === "go"
          ? [process.env.KIMEPOP_GO || "kimepop-go"]
          : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) =>
        execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe", timeout: 60000 });
      const fixture = network
        ? await require(path.join(process.cwd(), "tenants.cjs"))(runtime, driver)
        : null;
      run(tmp, "new", "catalog", "--db", driver);
      run(
        root,
        "m",
        "product",
        "-f",
        "region:string!,code:string!",
        "--module-options",
        JSON.stringify({ indexes: [{ fields: { region: 1, code: -1 }, options: { unique: true } }] }),
      );
      if (!network) run(root, "m", "warehouse", "-f", "name:string!");
      const workspace = require("../../gui/project")(root, cli);
      t.after(() => workspace.console.close());

      const create = async (tenant) => {
        const { connection, owner } = fixture?.accounts[tenant] || {};
        const data = {
          tenant,
          secret: randomBytes(36).toString("base64url"),
          purpose: "sales",
          revision: workspace.read().revision,
          connection,
          owner,
        };
        const plan = await workspace.tenants.handle({ action: "review", ...data });
        const result = await workspace.tenants.handle({
          action: "commit",
          ...data,
          id: plan.id,
          confirmed: true,
        });
        assert.equal(result.status, "complete");
        return result;
      };
      const east = await create("east"),
        west = await create("west");
      const server = await gui({ port: "0", chooseFolder: async () => root });
      t.after(() => server.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(16000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const base = "http://127.0.0.1:" + server.address().port + "/";
      const button = (name) => page.getByRole("button", { name, exact: true }).last();
      const click = (name) => button(name).click();
      const post = async (token, url, data) =>
        page.evaluate(
          async ({ token, url, data }) => {
            const r = await fetch("/" + url, {
              method: "POST",
              headers: { "content-type": "application/json", "x-kimepop-session": token },
              body: JSON.stringify(data),
            });
            return r.ok ? await r.json() : { error: r.status };
          },
          { token, url, data },
        );
      const shot = async (label, width = 1440) => {
        await page.setViewportSize({ width, height: 960 });
        await page.emulateMedia({ colorScheme: width < 1440 ? "dark" : "light" });
        await page.evaluate(
          (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
          width,
        );
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(
              process.env.KP_EVIDENCE,
              [runtime, driver, "tenant-indexes", label, width].join("-") + ".png",
            ),
          });
        if (label === "confirm") {
          assert.ok(
            await page.locator("dialog[open]").evaluate((d) => {
              const actions = Array.from(d.querySelectorAll("footer button")).map((x) =>
                x.getBoundingClientRect(),
              );
              return (
                actions.length === 2 &&
                actions[0].height === actions[1].height &&
                actions.every((a) => a.bottom <= d.getBoundingClientRect().bottom) &&
                d.scrollWidth <= d.clientWidth + 1
              );
            }),
            "Both confirmation actions should fit and have equal heights",
          );
        }
      };
      await page.goto(base);
      await click("Open project");
      await click("Choose folder…");
      await button("Review changes").waitFor();
      const parent = new URLSearchParams(new URL(page.url()).hash.slice(1)).get("project");
      for (const item of [east, west]) {
        const response = await post(parent, "tenants", { action: "open", id: item.id });
        assert.ok(response.session);
        item.session = response.session;
      }
      const open = async (tenant, view = "indexes") => {
        await page.goto("about:blank");
        await page.goto(base + "?view=" + view + "&module=product#project=" + tenant.session);
      };
      for (const view of ["field-rules", "numbering"]) {
        await open(east, view);
        await page.getByRole("heading", { name: "Project console" }).waitFor();
        assert.equal(await page.locator(".field-catalog,[data-view='field-rules'],[data-view='numbering']").count(), 0);
        await page.keyboard.press("Control+k");
        const palette = page.getByRole("dialog", { name: "Go to" });
        await palette.waitFor();
        assert.equal(await palette.getByRole("button", { name: /^(Numbering|Field settings)$/ }).count(), 0);
        await page.keyboard.press("Escape");
      }
      const readOnly = async () => {
        await page.getByRole("heading", { name: /Composite indexes/ }).waitFor();
        await shot("declarations");
        assert.equal(
          await page
            .getByRole("button", {
              name: /^(?:Add index|Edit fields|Fields|Edit index .*|Remove index .*|Review changes)$/,
            })
            .count(),
          0,
        );
        await page.getByText(/Shared declarations.*read.only/i).waitFor();
        await page.getByText("region ↑", { exact: true }).waitFor();
      };
      const { revision } = workspace.read();
      const query = { target: "product", revision };
      const request = (tenant, action, extra = {}) =>
        post(tenant.session, "indexes", { ...query, action, deploymentId: tenant.id, ...extra });
      const inspect = async () => {
        const response = page.waitForResponse((r) => r.url() === base + "indexes");
        await click("Inspect database");
        const r = await response;
        assert.equal(r.status(), 200);
        return r.json();
      };
      await open(east);
      await readOnly();
      assert.equal((await post(east.session, "review", { revision })).error, 422);
      if (!network) {
        const picker = button("Module · product");
        await picker.press("Enter");
        const selected = page.getByRole("option", { name: "product" });
        assert.equal(await selected.getAttribute("aria-selected"), "true");
        await page.keyboard.press("Escape");
        assert.ok(await picker.evaluate((b) => b === document.activeElement));
        await picker.click();
        await page.getByRole("option", { name: "warehouse" }).press("Enter");
        await page.getByText("No composite indexes declared for this module.").waitFor();
        assert.equal(new URL(page.url()).searchParams.get("module"), "warehouse");
        await page.goBack();
        await readOnly();
        assert.equal(new URL(page.url()).searchParams.get("module"), "product");
      }
      if (runtime === "go" && driver === "sqlite") {
        await shot("native");
        await click("Review schema");
        await page.getByRole("dialog").waitFor();
        assert.deepEqual(errors, []);
        return;
      }
      assert.equal((await request(east, "plan", { deploymentId: west.id })).error, 422);
      assert.equal((await post(east.session, "indexes", { ...query, action: "plan" })).error, 422);
      const plan = await inspect();
      assert.equal(plan.deploymentId, east.id);
      assert.equal(plan.create.length, 1);
      assert.ok(plan.id);
      assert.ok(!plan.approval);
      assert.equal((await request(west, "apply", { id: plan.id, confirmed: true })).error, 422);
      if (fixture) {
        const registry = await post(parent, "tenants", { action: "list" });
        const reset = await fixture.verify(registry.tenants);
        try {
          assert.equal((await request(east, "apply", { confirmed: true, id: plan.id })).error, 422);
          assert.equal((await request(east, "plan")).error, 422);
        } finally {
          await reset();
        }
      }
      await shot("review");
      await button("Review migration").press("Enter");
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      const text = await dialog.innerText();
      for (const item of [
        "east",
        plan.database,
        east.schema || "",
        "product",
        plan.create[0].name,
        "1 to create",
        "0 to drop",
      ])
        assert.ok(text.includes(item), item);
      await shot("confirm", 768);
      await shot("confirm", 320);
      const body = dialog.locator(".body");
      await body.focus();
      await page.keyboard.press("End");
      await page.waitForFunction(() => {
        const box = document.querySelector("dialog[open] .body");
        return box.scrollHeight <= box.clientHeight + box.scrollTop + 1;
      });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await button("Review migration").evaluate((b) => b === document.activeElement));
      await shot("dismissed");
      let commits = 0;
      await page.route("**/indexes", async (route) => {
        if (route.request().postDataJSON().action !== "apply") return route.continue();
        commits++;
        const real = await route.fetch();
        assert.equal(real.status(), 200);
        await route.abort("failed");
      });
      await click("Review migration");
      await click("Apply index migration");
      await button("Check status").waitFor();
      await page.unroute("**/indexes");
      assert.equal((await request(west, "status", { id: plan.id })).error, 422);
      assert.equal((await request(east, "status", { id: plan.id, deploymentId: west.id })).error, 422);
      assert.equal((await post(parent, "indexes", { ...query, action: "status", id: plan.id })).error, 422);
      assert.equal(
        (await post(parent, "indexes", { ...query, action: "status", id: plan.id, deploymentId: east.id }))
          .error,
        422,
      );
      await open({ session: parent });
      await button("Add index").waitFor();
      assert.equal(await button("Check status").count(), 0);
      await open(west, "migrations");
      await click("Review indexes");
      await readOnly();
      assert.equal(await button("Check status").count(), 0);
      const other = await inspect();
      assert.equal(other.deploymentId, west.id);
      assert.equal(other.create.length, 1);
      assert.equal(other.active.length, 0);
      if (driver === "sqlite") {
        const { DatabaseSync } = require("node:sqlite");
        const db = new DatabaseSync(
          path.join(workspace.console.directory(), "deployments", west.id, "service.db"),
        );
        try {
          db.prepare("INSERT INTO kp_documents(collection,record,payload) VALUES(?,?,?)").run(
            "product",
            "fixture",
            JSON.stringify({ region: "north", code: "A" }),
          );
        } finally {
          db.close();
        }
        assert.equal((await request(west, "apply", { id: other.id, confirmed: true })).error, 422);
        assert.equal((await request(west, "status", { id: other.id })).status, "rejected");
        assert.equal((await request(west, "plan")).records, 1);
      }
      await open(east);
      await page.reload();
      await page.route(
        "**/indexes",
        (route) => route.fulfill({ status: 422, json: { error: "Access temporarily unavailable." } }),
        { times: 1 },
      );
      await click("Check status");
      await button("Check status").waitFor();
      await page.reload();
      await click("Check status");
      await page.getByText(/Migration verified/).waitFor();
      assert.equal(commits, 1);
      const catalog = await inspect();
      assert.equal(catalog.active.length, 1);
      assert.ok(catalog.active[0].unique);
      assert.equal((await request(east, "apply", { id: plan.id, confirmed: true })).error, 422);
      if (driver === "sqlite") {
        const { DatabaseSync } = require("node:sqlite");
        for (const item of [east, west]) {
          const db = new DatabaseSync(
            path.join(workspace.console.directory(), "deployments", item.id, "service.db"),
            { readOnly: true },
          );
          try {
            assert.equal(
              db
                .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name=?")
                .get(plan.create[0].name).n,
              item === east ? 1 : 0,
            );
          } finally {
            db.close();
          }
        }
      }
      await click("Migrations");
      await page.getByText("Physical indexes · product", { exact: true }).waitFor();
      assert.equal(await page.getByText(/undefined unchanged/).count(), 0);
      await click("View receipt");
      const receipt = page.getByRole("dialog", { name: "Physical indexes · product" });
      await receipt.waitFor();
      const details = await receipt.innerText();
      for (const field of ["east", revision, plan.id, "Completed", "1 index change", "0 records checked"])
        assert.ok(details.includes(field), field);
      assert.ok(!details.includes(other.id));
      await page.keyboard.press("Escape");
      assert.ok(!fs.existsSync(path.join(root, "wrong.db")));
      assert.deepEqual(errors, []);
    },
  );
