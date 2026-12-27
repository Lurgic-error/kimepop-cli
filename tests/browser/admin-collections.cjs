// Real generated projects using private SQLite databases and short-lived credentials.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { browserType, fullTab } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");
const managedService = require("../fixtures/managed-service.cjs");

for (const runtime of ["go", "node"]) {
  test(
    runtime + " SQLite restricted collections, protected inputs and permission matrix",
    // Building, starting and exercising twelve journeys share a real database.
    // Bound each journey separately so the final reader checks keep their
    // own budget even when earlier writes are slow during the full matrix.
    { timeout: 480000 },
    async (t) => {
      const journey = (name, run) => t.test(name, { timeout: 90000 }, run);
      const go = runtime === "go";
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-admin-collections-"));
      const root = path.join(dir, "catalog");
      const before = process.env;
      const secret = () => randomBytes(20).toString("hex");
      const email = "owner@example.test";
      const password = secret();
      const pin = secret(),
        memo = secret(),
        replacement = secret();
      const database = path.join(dir, "fixture.db");
      process.env = {
        ...before,
        KIMEPOP_GUI_HOME: path.join(dir, "local"),
        KIMEPOP_FIELD_KEY: randomBytes(32).toString("base64"),
        AUTH_MODE: "jwt",
        JWT_SECRET: secret(),
        KIMEPOP_ACCOUNT_POLICY: "{}",
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        DB_DRIVER: "sqlite",
        DATABASE_URL: database,
      };
      for (const key of ["MONGO_URI", "KIMEPOP_IAM_ORIGIN", "KIMEPOP_FIELD_KEYS"]) delete process.env[key];
      let browser, host, db;
      t.after(async () => {
        db?.close();
        await browser?.close();
        host?.close();
        process.env = before;
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const cli = go
        ? [process.env.KIMEPOP_GO || "kimepop-go"]
        : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      run(dir, "new", "catalog", "--db", "sqlite");
      run(root, "m", "asset", "-f", "title:string!,pin:secret!,privateMemo:encrypted");
      for (const [name, actions] of [
        ["journal", ["create"]],
        ["book", ["list"]],
        ["entry", ["create", "list"]],
      ]) {
        run(root, "m", name, "-f", "title:string!");
        const file = path.join(
          root,
          go ? "internal" : "src",
          "modules",
          name,
          name + (go ? ".spec.json" : ".spec.js"),
        );
        const spec = JSON.parse(
          fs.readFileSync(file, "utf8").split("module.exports = ").at(-1).trim().replace(/;$/, ""),
        );
        spec.actions = actions;
        fs.writeFileSync(
          file,
          (go ? "" : "module.exports = ") + JSON.stringify(spec, null, 2) + (go ? "\n" : ";\n"),
        );
      }
      run(
        root,
        "m",
        "invoice",
        "-f",
        "code:string!,reference:uuid!,issuedOn:dateOnly!,issuedAt:timestamp!,receivedAt:date!,balance:integer!",
        "--field-options",
        JSON.stringify({
          reference: { dynamicDefault: "uuid" },
          issuedOn: { dynamicDefault: "today" },
          issuedAt: { dynamicDefault: "now" },
          receivedAt: { dynamicDefault: "now" },
          balance: { default: 0 },
        }),
      );
      run(
        root,
        "add-sub-module",
        "invoice",
        "line",
        "-f",
        "description:string!",
        "--module-options",
        JSON.stringify({ basePath: "bulk-lines" }),
      );
      run(root, "add-iam");
      run(root, "generate");
      if (go) {
        run(root, "migrate", "create", "baseline");
        run(root, "migrate", "apply");
      } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      // Run the actual service with only the saved key. Provisioning the
      // schema above must not leave a second source of field credentials.
      const fieldKey = process.env.KIMEPOP_FIELD_KEY;
      delete process.env.KIMEPOP_FIELD_KEY;
      host = await gui({ port: "0", chooseFolder: async () => root });
      browser = await browserType.launch();
      const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", () => errors.push("runtime"));
      const button = (name, section = page) => section.getByRole("button", { name, exact: true }).last();
      const click = (name, section) => button(name, section).click();
      const dialog = page.locator("dialog[open]").last();
      const field = (name) => dialog.getByLabel(name, { exact: true });
      // A committed write and the subsequent directory reload are separate
      // requests. Verify the receipt first, then check the rendered row.
      const requestWait = { timeout: 30000 };
      const saveAndCheck = async (label, matches, status) => {
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.url().endsWith("/admin") && matches(r.request().postDataJSON()),
            requestWait,
          ),
          click(label, dialog),
        ]);
        assert.equal(response.status(), 200);
        const receipt = await response.json();
        assert.equal(receipt.state, "complete");
        assert.equal(receipt.status, status);
      };
      // Keep private fixture values out of the test runner's locator diagnostics.
      const confidential = (name, value) =>
        field(name).evaluate((input, text) => {
          if (input.type !== "password") throw Error("Expected a masked field.");
          input.value = text;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }, value);
      const checkPrivate = async () => {
        const visible = await page.evaluate(() =>
          JSON.stringify([
            document.documentElement.outerHTML,
            history.state,
            location.href,
            localStorage,
            sessionStorage,
          ]),
        );
        for (const v of [pin, memo, replacement, password, fieldKey])
          assert.ok(!visible.includes(v), "Private input escaped its control.");
      };
      const post = (resource, action, body = {}) =>
        page.evaluate(
          async ({ resource, action, body }) => {
            const headers = {
              "Content-Type": "application/json",
              "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
            };
            const request = async (url, data) => {
              const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(data) });
              // Only a read of the exact operation receipt may be polled again.
              // A disputed write must reach the test without a second submission.
              if (res.status === 409 && url === "/operations" && action === "status") return { error: 409 };
              if (!res.ok) throw Error("Console request failed with HTTP " + res.status);
              return res.json();
            };
            const { revision } = await request("/project", {});
            return request("/" + resource, {
              action,
              id: crypto.randomUUID(),
              confirmed: true,
              revision,
              ...body,
            });
          },
          { resource, action, body },
        );
      if (process.env.KP_ADMIN_AXE)
        await page.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
      await page.goto("http://127.0.0.1:" + host.address().port + "/");
      await click("Open project");
      await click("Choose folder…");
      await button("Review changes").waitFor();
      const base = new URL(page.url());
      async function open(view, name) {
        const address = new URL(base);
        address.search = new URLSearchParams({ view, ...(name ? { module: name } : {}) });
        // The fixture can switch accounts through the API between visits.
        // Firefox keeps the old document on a same-URL fragment navigation.
        if (page.url() === address.href) await page.reload();
        else await page.goto(address.href);
        await page.locator("#editor .adm-main section, #editor .adm-main [role=alert]").first().waitFor(requestWait);
      }
      const capture = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, [runtime, browserType.name(), name].join("-") + ".png"),
          });
      };
      const layouts = async (name, target, active) => {
        if (!process.env.KP_ADMIN_VISUAL) return;
        await page.locator("#notice:empty").waitFor({ state: "attached" });
        for (const [width, height, mode, force] of [
          [1440, 920, "light", false],
          [768, 810, "dark", false],
          [320, 500, "dark", false],
          [320, 500, "light", true],
        ]) {
          const label = name + "-" + width + "-" + (force ? "forced" : mode);
          await page.setViewportSize({ width, height });
          await page.emulateMedia({ colorScheme: mode, forcedColors: force ? "active" : "none" });
          await page.evaluate(
            (size) => (document.documentElement.style.fontSize = size),
            width === 320 ? "200%" : "",
          );
          if (name === "matrix") {
            await button("Permission", target).focus();
            await page.keyboard.press(fullTab);
          } else await active.focus();
          assert.ok(
            await active.evaluate((e) => e === document.activeElement),
            "Expected " + label + " focus.",
          );
          await active.scrollIntoViewIfNeeded();
          await capture(label);
          const issues = await target.evaluate((box) => {
            const issues = [];
            if (document.documentElement.scrollWidth > innerWidth + 1) issues.push("page");
            const rect = document.activeElement.getBoundingClientRect();
            if (
              rect.top < -1 ||
              rect.bottom > innerHeight + 1 ||
              rect.left < -1 ||
              rect.right > innerWidth + 1
            )
              issues.push("focus");
            for (const el of box.querySelectorAll("label,footer,button,header,h2,p,input,th,td")) {
              if (!el.clientWidth) continue;
              const css = getComputedStyle(el);
              if (el.scrollWidth > el.clientWidth + 1 && el.tagName !== "INPUT") issues.push(el.tagName);
              if (
                new Set([
                  css.borderTopWidth,
                  css.borderRightWidth,
                  css.borderBottomWidth,
                  css.borderLeftWidth,
                ]).size > 1
              )
                issues.push("partial outline");
            }
            for (const footer of box.querySelectorAll("footer")) {
              const peers = Array.from(footer.querySelectorAll("button"), (b) => b.getBoundingClientRect());
              if (peers.length === 2 && peers[0].top === peers[1].top && peers[0].height !== peers[1].height)
                issues.push("footer heights");
            }
            return [...new Set(issues)];
          });
          assert.deepEqual(issues, [], label + " " + issues.join(", "));
          if (process.env.KP_ADMIN_AXE) {
            const report = await target.evaluate(async (el) => {
              const result = await window.axe.run(el, {
                runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
              });
              return {
                violations: result.violations.map((r) => ({
                  id: r.id,
                  targets: r.nodes.map((n) => n.target),
                })),
                passes: result.passes.length,
                incomplete: result.incomplete.map((r) => ({
                  id: r.id,
                  nodes: r.nodes.map(({ target }) => {
                    const element = document.querySelector(target[0]);
                    if (!element || r.id !== "color-contrast") return { target };
                    let surface = element;
                    while (
                      surface.parentElement &&
                      getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)"
                    )
                      surface = surface.parentElement;
                    return {
                      target,
                      color: getComputedStyle(element).color,
                      background: getComputedStyle(surface).backgroundColor,
                    };
                  }),
                })),
              };
            });
            if (process.env.KP_EVIDENCE)
              fs.writeFileSync(
                path.join(process.env.KP_EVIDENCE, [runtime, browserType.name(), label].join("-") + ".json"),
                JSON.stringify(report),
              );
            assert.deepEqual(report.violations, []);
          }
        }
        await page.evaluate(() => (document.documentElement.style.fontSize = ""));
        await page.setViewportSize({ width: 1440, height: 920 });
        await page.emulateMedia({ colorScheme: "light", forcedColors: "none" });
      };
      await journey("a field key saved through Environment reaches the managed service", async () => {
        const setup = new URL(base);
        setup.search = "?view=environment";
        await page.goto(setup.href);
        const key = page.getByLabel("Field encryption key", { exact: true });
        await key.evaluate((input, value) => {
          input.value = value;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }, fieldKey);
        await click("Review settings");
        await checkPrivate();
        await click("Save settings", dialog);
        await page.getByText("Settings saved", { exact: true }).waitFor();
        assert.equal(await key.evaluate((el) => el.readOnly && !el.value), true);
        await checkPrivate();
        await page.goto(base.href);
        await button("Review changes").waitFor();
      });
      assert.equal((await post("admin", "seed", { email, password })).state, "complete");
      await managedService(post, "start");
      let failure;
      try {
        await click("Console");
        await page.locator('[data-view="users"]').first().click();
        await click("Sign in");
        await field("Email").fill(email);
        await confidential("Password", password);
        await click("Sign in", dialog);
        await button("Add user").waitFor();
        db = new DatabaseSync(database, { readOnly: true });
        const records = () =>
          db
            .prepare(go ? "SELECT data AS raw FROM kp_records" : "SELECT payload AS raw FROM kp_documents")
            .all()
            .map(({ raw }) => JSON.parse(raw));
        await journey(
          "collection-only routes have independent capabilities and real identifiers",
          async () => {
            await open("records", "journal");
            assert.ok(await button("Add record").isVisible(), "Missing the create-only collection.");
            await page.getByText("List access is disabled for this module.").waitFor();
            await click("Add record");
            await field("title").fill("First journal");
            await click("Create record", dialog);
            await dialog.waitFor({ state: "hidden" });
            assert.equal(records().filter((r) => r.title === "First journal").length, 1);
            const journal = button("Module · journal");
            await journal.click();
            assert.equal(await journal.getAttribute("aria-expanded"), "true");
            await page.keyboard.press("ArrowUp");
            assert.equal(
              await page.getByRole("option", { name: "journal", exact: true }).getAttribute("aria-selected"),
              "true",
            );
            await page.keyboard.press("Escape");
            assert.ok(await journal.evaluate((el) => document.activeElement === el));
            await journal.click();
            await page.getByRole("option", { name: "book", exact: true }).click();
            await page.getByText("No records yet.").waitFor();
            assert.equal(new URL(page.url()).searchParams.get("module"), "book");
            assert.equal(await button("Add record").count(), 0);
            await button("Module · book").press("Enter");
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("Enter");
            await click("Add record");
            assert.equal(new URL(page.url()).searchParams.get("module"), "entry");
            await field("title").fill("First entry");
            await saveAndCheck(
              "Create record",
              (d) => d.route?.startsWith("POST ") && d.body?.title === "First entry",
              201,
            );
            const row = page.getByRole("row").filter({ hasText: "First entry" });
            await row.waitFor(requestWait);
            const entry = records().find((r) => r.title === "First entry");
            assert.ok(entry?.entryId);
            assert.ok(await button("Copy " + entry.entryId, row).isVisible());
            assert.equal(await row.getByRole("button", { name: /View record|Edit record/ }).count(), 0);
            await capture("collection");
          },
        );
        await journey("Records lets the service generate required defaults only on creation", async () => {
          await open("records", "invoice");
          await click("Add record");
          await click("Create record", dialog);
          assert.ok(await field("code").evaluate((el) => el.validity.valueMissing));
          await field("code").fill("First invoice");
          const generated = ["reference", "issuedOn", "issuedAt", "receivedAt"];
          for (const name of [...generated, "balance"]) {
            assert.equal(await field(name).inputValue(), "");
            assert.ok(await field(name).evaluate((el) => el.validity.valid), "Allow the default for " + name);
          }
          for (const [name, label] of Object.entries({
            reference: "Random UUID",
            issuedOn: "Current date (UTC)",
            issuedAt: "Current time (UTC)",
            receivedAt: "Current time (UTC)",
          })) {
            const text = await field(name).evaluate(
              (el) => document.getElementById(el.getAttribute("aria-describedby"))?.textContent,
            );
            assert.equal(text, "If left blank · " + label);
          }
          await layouts("generated-defaults", dialog, field("reference"));
          const creation = page.waitForRequest(
            (request) =>
              request.url().endsWith("/admin") && request.postDataJSON()?.route === "POST /api/v1/invoices",
          );
          await click("Create record", dialog);
          assert.deepEqual((await creation).postDataJSON().body, { code: "First invoice" });
          await page.getByText("First invoice", { exact: true }).first().waitFor();
          const created = records().find((r) => r.code === "First invoice");
          assert.ok(created?.invoiceId);
          assert.match(
            created.reference,
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
          );
          assert.equal(created.issuedOn, created.issuedAt.slice(0, 10));
          for (const value of [created.issuedAt, created.receivedAt])
            assert.ok(Math.abs(Date.parse(value) - Date.now()) < 60000);
          assert.equal(created.balance, 0);
          await page.reload();
          await click("Edit record");
          for (const name of generated) assert.equal(await field(name).inputValue(), created[name]);
          await field("reference").fill("");
          await click("Save record", dialog);
          assert.ok(await field("reference").evaluate((el) => el.validity.valueMissing));
          await field("reference").fill(created.reference);
          await field("code").fill("Revised invoice");
          const patch = page.waitForRequest(
            (request) =>
              request.url().endsWith("/admin") &&
              request.postDataJSON()?.route === "PATCH /api/v1/invoices/{invoiceId}",
          );
          await click("Save record", dialog);
          assert.deepEqual((await patch).postDataJSON().body, {
            code: "Revised invoice",
            version: created.version,
          });
          await page.getByText("Revised invoice", { exact: true }).first().waitFor();
          const revised = records().find((r) => r.invoiceId === created.invoiceId);
          assert.equal(revised.code, "Revised invoice");
          for (const name of generated) assert.equal(revised[name], created[name]);
        });
        const collection = "/api/v1/invoices/bulk-lines";
        const parent = async (code) => {
          const res = await post("admin", "call", { route: "POST /api/v1/invoices", body: { code } });
          assert.equal(res.status, 201);
          return records().find((row) => row.code === code).invoiceId;
        };
        await journey("Records creates a nested record and preserves its generated parent link", async () => {
          const invoice = await parent("Parent for Records");
          const { design } = await post("project", "read");
          const child = design.modules.find((m) => m.name === "invoice/line");
          assert.deepEqual(
            child.fields.map((f) => f.name),
            ["description"],
          );
          assert.ok(!child.recordParent);
          await open("records", child.name);
          assert.ok(await button("Module · invoice/line").isVisible(), "Missing the nested collection.");
          await click("Add record");
          const choose = button("Parent invoice · Choose", dialog);
          await choose.waitFor();
          await field("description").fill("Linked line");
          await click("Create record", dialog);
          const missing = dialog.getByText("Choose a parent invoice.", { exact: true });
          await missing.waitFor();
          await field("description").fill("Linked line again");
          assert.ok(await missing.isVisible());
          await field("description").fill("Linked line");
          await choose.press("Enter");
          const choice = dialog.getByRole("option", { name: "Parent for Records · " + invoice, exact: true });
          await choice.press("Enter");
          assert.ok(await missing.isHidden(), "A valid parent should dismiss the parent-specific error.");
          const selected = button("Parent invoice · Parent for Records · " + invoice, dialog);
          await layouts("child-record", dialog, selected);
          await selected.click();
          await dialog.getByRole("option", { name: "Enter a known ID", exact: true }).click();
          const manual = field("Parent invoice ID");
          await manual.fill("bad/id");
          await click("Create record", dialog);
          const invalid = dialog.getByText("Check the parent invoice ID.", { exact: true });
          await invalid.waitFor();
          assert.equal(await field("description").inputValue(), "Linked line");
          await manual.fill(invoice);
          assert.ok(await invalid.isHidden(), "Correcting a parent ID should dismiss its error.");
          await manual.fill("bad/id");
          await click("Create record", dialog);
          await invalid.waitFor();
          await click("Parent invoice · Enter a known ID", dialog);
          await choice.click();
          assert.ok(await manual.isHidden());
          assert.ok(await invalid.isHidden(), "Selecting an existing parent should dismiss any ID error.");
          await click("Create record", dialog);
          await page.getByText("Linked line", { exact: true }).first().waitFor();
          const line = records().find((r) => r.description === "Linked line");
          assert.equal(line.invoice, invoice);
          assert.ok(line.lineId);
          await page.reload();
          await click("Edit record");
          await field("description").fill("Updated line");
          assert.equal(await dialog.getByRole("button", { name: /^Parent invoice/ }).count(), 0);
          assert.equal(await field("invoice").count(), 0);
          await saveAndCheck("Save record", (d) => d.route?.startsWith("PATCH " + collection + "/"), 200);
          await page.getByText("Updated line", { exact: true }).first().waitFor(requestWait);
          const updated = records().find((r) => r.lineId === line.lineId);
          assert.equal(updated.invoice, invoice);
          assert.equal(updated.description, "Updated line");
        });
        await journey(
          "API testing treats bulk-lines as a collection and its bulk endpoint as a batch",
          async () => {
            const invoice = await parent("Parent for API");
            const hint = "Set “invoice” to the parent invoice ID. This link cannot change after creation.";
            await open("docs");
            for (const method of ["GET", "POST"]) {
              const row = page
                .getByRole("row")
                .filter({ has: page.getByRole("cell", { name: collection, exact: true }) })
                .filter({ has: page.getByRole("cell", { name: method, exact: true }) });
              await click("Inspect", row);
              const guidance = dialog.getByText(hint, { exact: true });
              assert.equal(
                await guidance.count(),
                method === "POST" ? 1 : 0,
                "Explain the parent on creation.",
              );
              await click("Done", dialog);
            }
            const send = async (url) => {
              const address = new URL(base);
              address.search = new URLSearchParams({
                view: "api",
                module: "invoice/line",
                endpoint: "POST " + url,
              });
              await page.goto(address.href);
              await button("Endpoint · POST " + url).waitFor();
              assert.ok(
                await page.getByText(hint, { exact: true }).isVisible(),
                "Show the required parent ID.",
              );
              await page
                .getByLabel("JSON body", { exact: true })
                .fill(JSON.stringify({ invoice, description: "API line" }));
              await click("Send request");
              await page
                .getByText(/Review API write|Specify 1–100 items or IDs/)
                .first()
                .waitFor();
            };
            await send(collection + "/bulk");
            assert.equal(await button("Send POST", dialog).count(), 0);
            await page.getByText("Specify 1–100 items or IDs.", { exact: true }).first().waitFor();
            await page.getByLabel("JSON body", { exact: true }).fill("{}");
            await send(collection);
            assert.ok(await button("Send POST", dialog).isVisible(), "Only exact batch paths require items.");
            await click("Send POST", dialog);
            await page.getByText("HTTP 201", { exact: true }).waitFor();
            const lines = records().filter((r) => r.description === "API line");
            assert.equal(lines.length, 1);
            assert.equal(lines[0].invoice, invoice);
          },
        );
        await journey("masked create, keep, and explicit replacement leave no private echoes", async () => {
          await open("records", "asset");
          await click("Add record");
          await field("title").fill("Asset A");
          assert.equal(await dialog.locator("input[type=password]").count(), 2);
          assert.ok(await field("pin").evaluate((el) => el.required && el.autocomplete === "off"));
          await capture("new-asset");
          await layouts("new-asset", dialog, field("pin"));
          await click("Create record", dialog);
          assert.ok(await field("pin").evaluate((el) => !el.validity.valid));
          // Test keyboard validation using a non-secret placeholder. The real
          // fixture value stays out of Playwright locator diagnostics.
          await field("pin").press("x");
          assert.ok(await field("pin").evaluate(el => el.validity.customError));
          await field("pin").press("Backspace");
          assert.ok(await field("pin").evaluate(el => !el.validity.customError && el.validity.valueMissing));
          await confidential("pin", pin.slice(0, 5));
          assert.ok(await field("pin").evaluate((el) => el.validity.customError));
          await confidential("pin", pin);
          await confidential("privateMemo", memo);
          await checkPrivate();
          await click("Create record", dialog);
          await page.getByText("Asset A", { exact: true }).first().waitFor();
          const before = records().find((r) => r.title === "Asset A");
          assert.ok(before?.pin && before.privateMemo);
          assert.ok(before.pin !== pin && before.privateMemo !== memo);
          await checkPrivate();
          await click("View record");
          assert.ok(!(await dialog.innerText()).includes(before.pin));
          assert.ok(!(await dialog.innerText()).includes(before.privateMemo));
          await click("Done");
          await click("Edit record");
          await field("title").fill("Asset B");
          assert.ok(!(await field("pin").inputValue()) && !(await field("privateMemo").inputValue()));
          await click("Save record", dialog);
          await page.getByText("Asset B", { exact: true }).first().waitFor();
          const kept = records().find((r) => r.title === "Asset B");
          assert.ok(kept?.pin === before.pin);
          await click("Edit record");
          await confidential("pin", replacement);
          await click("Save record", dialog);
          await page.getByRole("dialog", { name: "Replace protected values" }).waitFor();
          await checkPrivate();
          await click("Cancel", dialog);
          assert.ok((await field("pin").inputValue()) === replacement);
          await click("Save record", dialog);
          await click("Replace values", dialog);
          await dialog.waitFor({ state: "hidden" });
          const changed = records().find((r) => r.title === "Asset B");
          assert.ok(changed?.pin && changed.pin !== before.pin && changed.pin !== replacement);
          const log = JSON.stringify(await post("admin", "activity"));
          for (const value of [pin, memo, replacement]) assert.ok(!log.includes(value));
          await checkPrivate();
        });
        await journey(
          "lost response to a protected create recovers without a replay or a saved secret",
          async () => {
            let sends = 0;
            const loseReply = async (route) => {
              const { action, route: id } = route.request().postDataJSON();
              if (action !== "call" || id !== "POST /api/v1/assets") return route.continue();
              sends++;
              await route.fetch();
              return route.abort("failed");
            };
            await page.route("**/admin", loseReply);
            try {
              await click("Add record");
              await field("title").fill("Recovered asset");
              await confidential("pin", pin);
              await click("Create record", dialog);
              await button("Check status").waitFor();
              await checkPrivate();
              await page.reload();
              await click("Check status");
              await click("Refresh results");
              await page.getByText("Recovered asset", { exact: true }).first().waitFor();
              assert.equal(sends, 1);
              assert.equal(records().filter((r) => r.title === "Recovered asset").length, 1);
              await checkPrivate();
            } finally {
              await page.unroute("**/admin", loseReply);
            }
          },
        );
        await journey(
          "the matrix reopens the authorized role editor and preserves system role protections",
          async () => {
            await open("roles");
            const matrix = page.getByRole("region", { name: "Permission matrix" });
            for (const name of ["auditors", "readers"]) {
              await click("Add role");
              await field("Role name").fill(name);
              await field("asset:read").check({ force: true });
              await click("Create role", dialog);
              await click("Grant permissions", dialog);
              await matrix.getByText(name, { exact: true }).first().waitFor();
            }
            const edit = button("Edit role readers", matrix);
            assert.ok(await edit.isVisible(), "Missing role action in the matrix.");
            const register = page.getByRole("region", { name: "Roles", exact: true });
            const editorNames = () =>
              matrix
                .getByRole("button", { name: /^Edit role / })
                .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
            for (const ordered of [
              ["auditors", "readers"],
              ["readers", "auditors"],
            ]) {
              await click("Role", register);
              assert.deepEqual(
                await editorNames(),
                ordered.map((name) => "Edit role " + name),
              );
            }
            const roleSearch = page.getByRole("textbox", { name: "Search Roles", exact: true });
            const permissionSearch = page.getByRole("textbox", {
              name: "Search Permission matrix",
              exact: true,
            });
            await roleSearch.fill("readers");
            assert.deepEqual(await editorNames(), ["Edit role readers"]);
            await permissionSearch.fill("asset:");
            await click("Permission", matrix);
            await click("Permission", matrix);
            const firstGrant = async () => matrix.locator("tbody tr:first-child td:first-child").innerText();
            const initial = await firstGrant();
            assert.ok(initial.startsWith("asset:"));
            assert.equal(
              await matrix.getByRole("columnheader").first().getAttribute("aria-sort"),
              "descending",
            );
            await layouts("matrix", matrix, edit);
            await edit.focus();
            await page.keyboard.press("Enter");
            await field("asset:read").waitFor();
            assert.ok(await field("asset:read").isChecked());
            await field("asset:create").check({ force: true });
            await click("Save role", dialog);
            await page.getByRole("dialog", { name: "Review permission grants" }).waitFor();
            assert.ok((await dialog.innerText()).includes("readers"));
            await click("Grant permissions", dialog);
            // Wait for the freshly authorized list, not the old matrix still
            // mounted behind the pending form while PATCH is in flight.
            await register
              .getByRole("row")
              .filter({ hasText: "readers" })
              .getByText("2", { exact: true })
              .waitFor();
            await edit.waitFor();
            assert.equal(await roleSearch.inputValue(), "readers");
            assert.equal(await permissionSearch.inputValue(), "asset:");
            assert.equal(await firstGrant(), initial);
            assert.deepEqual(await editorNames(), ["Edit role readers"]);
            await edit.click();
            assert.ok(await field("asset:create").isChecked());
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
            assert.ok(await edit.evaluate((e) => e === document.activeElement));
            await capture("matrix");
          },
        );
        await journey("record documentation separates write-only inputs from public data", async () => {
          await open("docs");
          for (const method of ["GET", "POST"]) {
            const row = page
              .getByRole("row")
              .filter({
                has: page.getByRole("cell", { name: "/api/v1/assets", exact: true }),
              })
              .filter({ has: page.getByRole("cell", { name: method, exact: true }) });
            await click("Inspect", row);
            const inputs = dialog.getByRole("region", { name: "Protected inputs" });
            if (method === "GET") {
              assert.equal(await inputs.count(), 0);
              assert.equal(await dialog.getByText("pin", { exact: true }).count(), 0);
            } else {
              assert.equal(await inputs.count(), 1);
              assert.ok(await inputs.getByText("pin", { exact: true }).isVisible());
              assert.ok(await inputs.getByText("privateMemo", { exact: true }).isVisible());
              await checkPrivate();
            }
            await click("Done", dialog);
          }
        });
        await journey(
          "an unavailable permission check offers a safe retry without loading account data",
          async () => {
            let blocked = false,
              reads = 0;
            const check = async (route) => {
              const data = route.request().postDataJSON();
              if (data.action === "permitted-routes" && !blocked) {
                blocked = true;
                return route.abort();
              }
              if (data.route === "GET /api/v1/users") reads++;
              return route.continue();
            };
            await page.route("**/admin", check);
            try {
              await open("users");
              await page.getByText(/Could not check your permissions/).waitFor();
              assert.equal(reads, 0);
              assert.equal(await button("Add user").count(), 0);
              const retry = page
                .locator("#editor section")
                .filter({ hasText: "Could not check your permissions" })
                .last();
              await layouts("permission-retry", retry, button("Retry", retry));
              await button("Retry").press("Enter");
              await button("Add user").waitFor();
              assert.equal(reads, 1);
            } finally {
              await page.unroute("**/admin", check);
            }
          },
        );
        await journey("delegated user changes preserve roles without reading the role directory", async () => {
          const { routes } = await post("admin", "describe");
          const call = (route, body) => post("admin", "call", { route, body });
          const operator = { email: "operator@example.test", password: secret() };
          const permissions = ["GET /users", "POST /users", "PATCH /users/{userId}", "GET /sessions"].map(
            (id) => routes.find((r) => r.id === id.replace(" /", " /api/v1/")).permission,
          );
          permissions.push(routes.find((r) => r.module === "entry" && r.method === "POST").permission);
          permissions.push(routes.find((r) => r.id === "POST " + collection).permission);
          assert.equal(
            (
              await call("POST /api/v1/users", {
                ...operator,
                fullName: "Operator",
                roles: [],
                directPermissions: permissions,
              })
            ).status,
            201,
          );
          assert.equal(
            (
              await call("POST /api/v1/users", {
                email: "member@example.test",
                password: secret(),
                fullName: "Assigned member",
                roles: ["readers"],
              })
            ).status,
            201,
          );
          await post("admin", "logout");
          assert.equal((await post("admin", "login", operator)).status, 200);
          let roleReads = 0,
            parentReads = 0;
          const track = (r) => {
            if (r.url().endsWith("/admin") && r.postDataJSON()?.route === "GET /api/v1/roles") roleReads++;
            if (r.url().endsWith("/admin") && r.postDataJSON()?.route === "GET /api/v1/invoices")
              parentReads++;
          };
          try {
            assert.equal((await call("GET /api/v1/roles")).status, 403);
            page.on("request", track);
            await open("users");
            await click("Sessions");
            await dialog.getByRole("region", { name: "Refresh sessions" }).waitFor();
            assert.equal(await button("Revoke", dialog).count(), 0);
            await click("Done", dialog);
            await click("Add user");
            await field("Email").waitFor();
            await field("Email").fill("unassigned@example.test");
            await field("Full name").fill("Unassigned member");
            await confidential("Password", secret());
            await click("Create user", dialog);
            await saveAndCheck("Create account", (d) => d.route === "POST /api/v1/users", 201);
            await page.getByRole("row").getByText("Unassigned member", { exact: true }).waitFor(requestWait);
            const assigned = page
              .getByRole("row")
              .filter({ has: page.getByText("Assigned member", { exact: true }) });
            await click("Edit user", assigned);
            await field("Full name").fill("Renamed member");
            await click("Save user", dialog);
            await dialog.getByText("Unchanged", { exact: true }).waitFor();
            await saveAndCheck("Update account", (d) => d.route?.startsWith("PATCH /api/v1/users/"), 200);
            await page.getByRole("row").getByText("Renamed member", { exact: true }).waitFor(requestWait);
            assert.equal(roleReads, 0);
            const users = (await call("GET /api/v1/users")).body.data;
            const roles = (name) => users.find((u) => u.fullName === name).roles || [];
            assert.deepEqual(roles("Renamed member"), ["readers"]);
            assert.deepEqual(roles("Unassigned member"), []);
            await open("records", "entry");
            const limited = page
              .locator("#editor section")
              .filter({ hasText: "Your account cannot view this list." })
              .last();
            await limited.waitFor();
            const add = button("Add record", limited);
            await layouts("create-only", limited, add);
            await add.press("Enter");
            await field("title").waitFor();
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
            await open("records", "invoice/line");
            await click("Add record");
            const invoice = records().find((row) => row.code === "Parent for Records").invoiceId;
            const parentId = field("Parent invoice ID");
            await layouts("known-parent-id", dialog, parentId);
            await parentId.fill("missing-invoice");
            assert.equal(await dialog.getByRole("button", { name: /^Parent invoice/ }).count(), 0);
            await field("description").fill("Known ID");
            await click("Create record", dialog);
            const rejection = dialog.getByRole("alert").filter({ hasText: /HTTP 4/ });
            await rejection.waitFor();
            await parentId.fill(invoice);
            assert.ok(await rejection.isVisible(), "Do not clear a service response on local edits.");
            assert.equal(await field("description").inputValue(), "Known ID");
            assert.ok(!records().some((row) => row.description === "Known ID"));
            // The fixture logs out through the host directly. Finish the
            // editor's post-save permission check before switching accounts.
            const refreshed = page.waitForResponse(
              (r) => r.url().endsWith("/admin") && r.request().postDataJSON()?.action === "permitted-routes",
            );
            await click("Create record", dialog);
            await dialog.waitFor({ state: "hidden" });
            assert.ok((await refreshed).ok());
            await limited.waitFor();
            assert.equal(records().find((row) => row.description === "Known ID")?.invoice, invoice);
            assert.equal(parentReads, 0);
          } finally {
            page.off("request", track);
            await post("admin", "logout");
            assert.equal((await post("admin", "login", { email, password })).status, 200);
          }
        });
        await journey(
          "read-only grant holders cannot alter permission assignments or protected data",
          async () => {
            const { routes, archiveScope: ownerScope } = await post("admin", "describe");
            const permission = (resource) =>
              routes.find((r) => r.id === "GET /api/v1/" + resource).permission;
            const call = (route, body, params = {}) => post("admin", "call", { route, body, params });
            const reader = { email: "observer@example.test", password: secret() };
            const created = await call("POST /api/v1/users", {
              ...reader,
              fullName: "Observer",
              roles: [],
              directPermissions: [
                permission("roles"),
                permission("assets"),
                permission("users"),
                permission("invoices/bulk-lines"),
              ],
            });
            assert.equal(created.state, "complete");
            assert.equal((await post("admin", "logout")).state, "complete");
            const permissions = (archiveScope) => post("admin", "permitted-routes", { archiveScope });
            await assert.rejects(permissions((await post("admin", "describe")).archiveScope), /HTTP 422/);
            assert.equal((await post("admin", "login", reader)).state, "complete");
            const { archiveScope } = await post("admin", "describe");
            await assert.rejects(permissions(ownerScope), /HTTP 422/);
            await assert.rejects(permissions(undefined), /HTTP 422/);
            const visible = await permissions(archiveScope);
            assert.deepEqual(Object.keys(visible), ["routes"]);
            assert.ok(visible.routes.includes("GET /api/v1/users"));
            assert.ok(visible.routes.includes("GET /api/v1/assets"));
            for (const route of ["POST /api/v1/assets", "POST /api/v1/users", "GET /api/v1/sessions"])
              assert.ok(!visible.routes.includes(route));
            const roles = await call("GET /api/v1/roles");
            assert.equal(roles.status, 200);
            const role = roles.body.data.find((r) => r.name === "readers");
            assert.ok(role?.roleId);
            const denied = await call(
              "PATCH /api/v1/roles/{roleId}",
              {
                permissions: [],
                version: role.version,
              },
              { roleId: role.roleId },
            );
            assert.equal(denied.status, 403);
            const rejection = await call("POST /api/v1/assets", { title: "Denied", pin });
            assert.equal(rejection.status, 403);
            assert.ok(!JSON.stringify(rejection).includes(pin));
            assert.ok(!records().some((r) => r.title === "Denied"));
            await open("roles");
            const matrix = page.getByRole("region", { name: "Permission matrix" });
            await matrix.waitFor();
            assert.equal(await matrix.getByRole("button", { name: /^Edit role / }).count(), 0);
            assert.equal(await button("Add role").count(), 0);
            assert.equal(await button("Edit role").count(), 0);
            await open("users");
            await button("View user").waitFor();
            for (const action of ["Add user", "Edit user", "Sessions"])
              assert.equal(await button(action).count(), 0, "A reader should not be offered " + action);
            assert.equal((await call("GET /api/v1/sessions")).status, 403);
            assert.equal((await call("GET /api/v1/invoices")).status, 403);
            assert.equal((await call("GET " + collection)).status, 200);
            assert.equal((await call("POST " + collection, { description: "Denied line" })).status, 403);
            await open("records", "invoice/line");
            await page.getByText("Updated line", { exact: true }).first().waitFor();
            assert.equal(await button("Add record").count(), 0);
            assert.equal(await button("Edit record").count(), 0);
            await open("records", "asset");
            await page.getByText("Asset B", { exact: true }).first().waitFor();
            assert.equal(await button("Add record").count(), 0);
            assert.equal(await button("Edit record").count(), 0);
          },
        );
        assert.equal(errors.length, 0);
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        try {
          await managedService(post, "stop");
        } catch (error) {
          if (failure) throw new AggregateError([failure, error], "Collection journey and server shutdown failed");
          throw error;
        }
      }
    },
  );
}
