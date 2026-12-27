// Local generated services only. The browser never receives database credentials.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { browserType } = require("./fixture-engine.cjs");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");
const gui = require("../../gui/server");

for (const runtime of ["node", "go"])
  test(
    runtime + " Records selects local references with fresh permissions and preserves an inaccessible target",
    {
      timeout: 420000,
    },
    async (t) => {
      const go = runtime === "go";
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-reference-fields-"));
      const root = path.join(tmp, "registry");
      const database = path.join(tmp, "local.db");
      const previous = process.env;
      const secret = () => randomBytes(32).toString("hex");
      const owner = { email: "owner@example.test", password: secret() };
      const limited = { email: "operator@example.test", password: secret() };
      const binary = previous.KIMEPOP_GUI_TEST_GO || previous.KIMEPOP_GO || "kimepop-go";
      process.env = {
        ...testEnvironment(previous, tmp),
        ...(previous.CFFIXED_USER_HOME && { CFFIXED_USER_HOME: previous.CFFIXED_USER_HOME }),
        KIMEPOP_GO: binary,
        KIMEPOP_GUI_TEST_GO: binary,
        GOPROXY: "off",
        GOFLAGS: "-p=1",
        AUTH_MODE: "jwt",
        JWT_SECRET: secret(),
        KIMEPOP_ACCOUNT_POLICY: "{}",
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        DB_DRIVER: "sqlite",
        DATABASE_URL: database,
      };
      let browser, host, db, stop;
      t.after(async () => {
        db?.close();
        if (stop) await stop().catch(() => {});
        await browser?.close();
        host?.close();
        process.env = previous;
        fs.rmSync(tmp, { recursive: true, force: true });
      });
      const cli = go ? [binary] : [process.execPath, require.resolve("../../bin/cli")];
      const run = (cwd, ...args) => execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, stdio: "pipe" });
      run(tmp, "new", "registry", "--db", "sqlite");
      run(root, "m", "category", "-f", "title:string!,name:string,active:boolean!",
        "--field-options", JSON.stringify({name:{visibleWhen:{active:true}}}));
      run(root, "m", "group", "-f", "title:string!");
      run(
        root,
        "m",
        "profile",
        "-f",
        "title:string!,category:ref(category),subject:polymorphicRef(category,group),related:ref(category)[]",
      );
      run(root, "add-iam");
      run(root, "generate");
      if (go) {
        run(root, "migrate", "create", "initial");
        run(root, "migrate", "apply");
      } else execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      host = await gui({ port: "0", chooseFolder: async () => root });
      browser = await browserType.launch();
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(25000);
      const origin = "http://127.0.0.1:" + host.address().port;
      const headers = { Origin: origin };
      const send = async (endpoint, body = {}) => {
        // The first IAM fixture command may compile a generated service.
        // Keep Playwright request headers out of setup failure reports.
        const reply = await page.request
          .post(origin + endpoint, { data: body, headers, timeout: body.action === "seed" ? 120000 : 30000 })
          .catch(() => {
            throw Error("Fixture request failed for " + (body.action || endpoint));
          });
        if (!reply.ok()) throw Error("Fixture " + endpoint + " HTTP " + reply.status());
        return reply.json();
      };
      headers["X-Kimepop-Session"] = (await send("/choose")).session;
      const { revision } = await send("/project");
      const post = (action, args = {}, endpoint = "/admin") =>
        send(endpoint, { action, revision, id: randomUUID(), confirmed: true, ...args });
      const call = (route, body) => post("call", { route, body });
      assert.equal((await post("seed", owner)).state, "complete");
      await post("start", {}, "/operations");
      stop = () => post("stop", {}, "/operations");
      for (let i = 0; ; i++) {
        const { server } = await post("status", {}, "/operations");
        if (server.status === "Running") break;
        assert.ok(i < 220, "Private service did not start");
        await page.waitForTimeout(500);
      }
      assert.equal((await post("login", owner)).status, 200);
      const { routes } = await post("describe");
      const access = new Set(routes.filter((r) => r.module === "profile").map((r) => r.permission));
      assert.equal(
        (
          await call("POST /api/v1/users", {
            ...limited,
            fullName: "Operator",
            roles: [],
            directPermissions: [...access].filter((p) => p?.startsWith("profile:")),
          })
        ).status,
        201,
      );
      const titles = Array.from({ length: 21 }, (_, i) => ({
        title: "Category " + (i + 1), name: "Conditional label " + (i+1), active: true,
      }));
      assert.equal((await call("POST /api/v1/categories/bulk", { items: titles })).status, 201);
      assert.equal((await call("POST /api/v1/groups", { title: "Warehouse" })).status, 201);
      db = new DatabaseSync(database, { readOnly: true });
      const rows = () =>
        db
          .prepare(go ? "SELECT data AS raw FROM kp_records" : "SELECT payload AS raw FROM kp_documents")
          .all()
          .flatMap(({ raw }) => {
            try {
              return [JSON.parse(raw)];
            } catch {
              return [];
            }
          });
      const groupId = rows().find((r) => r?.title === "Warehouse").groupId;
      const profile = () => rows().find((r) => r?.profileId);
      const requests = [],
        failures = [];
      const targetReads = [];
      page.on("pageerror", () => failures.push("script"));
      page.on("request", (req) => {
        if (req.method() !== "POST" || new URL(req.url()).pathname !== "/admin") return;
        const call = req.postDataJSON();
        if (call.action !== "call") return;
        if (/^GET .*\/(categories|groups)(\/.*)?$/.test(call.route)) targetReads.push(call);
        if (/^(POST|PATCH) .*\/profiles(\/.*)?$/.test(call.route)) requests.push(call.body);
      });
      const address = origin + "/?view=records&module=profile#project=" + headers["X-Kimepop-Session"];
      const dialog = (name) => page.getByRole("dialog", { name, exact: true });
      const button = (name, where = page) => where.getByRole("button", { name, exact: true });
      const field = (name, where) => where.getByLabel(name, { exact: true });
      const snapshot = async (name, where) => {
        assert.ok(
          await where.evaluate((d) =>
            [
              d,
              ...d.querySelectorAll(".adm-reference, .adm-reference-results, .adm-reference-results button"),
            ].every((el) => el.scrollWidth <= el.clientWidth + 1),
          ),
        );
        assert.ok(
          await where.evaluate((d) =>
            [
              ...d.querySelectorAll(".adm-reference-input, .adm-reference-browser footer, footer .adm-actions"),
            ].every((row) => {
              const boxes = [...row.children]
                .filter((e) => e.matches("input,button") && !e.hidden)
                .map((e) => e.getBoundingClientRect());
              return boxes.every((a) => boxes.every((b) => a.top !== b.top || a.height === b.height));
            }),
          ),
        );
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(process.env.KP_EVIDENCE, runtime + "-" + browserType.name() + "-" + name + ".png"),
          });
      };
      await page.goto(address);
      await button("Add record").click();
      const editor = dialog("Add record");
      await field("title", editor).fill("First profile");
      assert.equal(targetReads.length, 0);
      const browse = button("Browse category references", editor);
      await snapshot("blank", editor);
      assert.equal(await browse.count(), 1, "Category records are selectable without knowing their ID");
      await browse.press("Enter");
      const choices = dialog("Choose category");
      await button("Next", choices).waitFor();
      assert.equal(targetReads.length, 1);
      assert.equal(targetReads[0].query.limit, "20");
      assert.ok(!(await choices.innerText()).includes("Conditional label"), "Use stable public labels in related records.");
      assert.ok((await choices.innerText()).includes("Category "));
      await snapshot("browse", choices);
      await button("Next", choices).click();
      await choices.getByText("Page 2", { exact: true }).waitFor();
      assert.equal(await choices.locator(".adm-reference-results button").count(), 1);
      await page.keyboard.press("Escape");
      assert.ok(await browse.evaluate((b) => document.activeElement === b));
      assert.equal(await field("category", editor).inputValue(), "");
      await browse.click();
      const list = choices.locator(".adm-reference-results button");
      await list.first().waitFor();
      const firstId = await list.first().locator("code").innerText();
      const secondId = await list.nth(1).locator("code").innerText();
      // Deliver a real successful response after cancelling the chooser. The
      // network delay is simulated, the target and policy checks are real.
      const late = async (route) => {
        const incoming = route.request().postDataJSON();
        if (!incoming?.route?.startsWith("GET /api/v1/categories/")) return route.continue();
        const response = await route.fetch();
        await page.keyboard.press("Escape");
        await route.fulfill({ response });
      };
      await page.route("**/admin", late);
      const responded = page.waitForResponse(
        (r) =>
          r.url().endsWith("/admin") && r.request().postDataJSON().route?.startsWith("GET /api/v1/categories/"),
      );
      await list.nth(1).click();
      assert.equal((await (await responded).json()).status, 200);
      await page.unroute("**/admin", late);
      await choices.waitFor({ state: "hidden" });
      assert.equal(await field("category", editor).inputValue(), "");
      await browse.click();
      await list.first().waitFor();
      const filter = field("Filter this page", choices);
      await filter.fill("no-results-here");
      await choices.getByText("No matches on this page.", { exact: true }).waitFor();
      await filter.fill(firstId);
      await filter.press("ArrowDown");
      assert.ok(await list.first().evaluate((row) => document.activeElement === row));
      await page.keyboard.press("Enter");
      await choices.waitFor({ state: "hidden" });
      assert.equal(await field("category", editor).inputValue(), firstId);
      await page.setViewportSize({ width: 768, height: 750 });
      await page.emulateMedia({ colorScheme: "dark" });
      const pickModule = button("subject module · Choose module", editor);
      await pickModule.press("Enter");
      await editor.getByRole("option", { name: "group", exact: true }).click();
      await button("Browse subject references", editor).click();
      const subject = dialog("Choose subject");
      await subject.getByText("Warehouse", { exact: true }).waitFor();
      await snapshot("subject-dark", subject);
      await subject.locator(".adm-reference-results button").first().click();
      await subject.waitFor({ state: "hidden" });
      await button("Browse related references", editor).click();
      const related = dialog("Choose related");
      await related.locator(".adm-reference-results button").first().click();
      await related.waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 320, height: 520 });
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      await page.emulateMedia({ forcedColors: "active" });
      await button("Browse related references", editor).focus();
      await button("Browse related references", editor).scrollIntoViewIfNeeded();
      await snapshot("editor-narrow", editor);
      assert.ok(
        await button("Browse related references", editor).evaluate(
          (b) => b.offsetWidth === b.parentElement.clientWidth,
        ),
        "Browse has a dedicated row at 320 px with 200% text",
      );
      await browse.click();
      await list.first().waitFor();
      await snapshot("browse-narrow", choices);
      const check = choices.locator("button[aria-current] svg");
      assert.ok(
        await check.evaluate(
          (e) => getComputedStyle(e).borderTopWidth === "0px" && getComputedStyle(e).color !== "rgba(0, 0, 0, 0)",
        ),
        "Selected reference uses a visible tick",
      );
      await page.keyboard.press("Escape");
      await field("related", editor).fill("[");
      await button("Create record", editor).click();
      await editor.getByText("Enter one record ID per line or a JSON array of IDs.", { exact: true }).waitFor();
      assert.equal(await field("title", editor).inputValue(), "First profile");
      assert.equal(requests.length, 0);
      await field("related", editor).fill(JSON.stringify([firstId]));
      await button("Create record", editor).click();
      await editor.waitFor({ state: "hidden" });
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
      await page.emulateMedia({ forcedColors: "none" });
      await page.setViewportSize({ width: 1440, height: 900 });
      await button("Edit record").waitFor();
      assert.equal(profile().category, firstId);
      assert.deepEqual(profile().subject, { module: "group", id: groupId });
      assert.deepEqual(profile().related, [firstId]);
      await page.reload();
      await button("Edit record").click();
      const edit = dialog("Edit record");
      assert.equal(await field("category", edit).inputValue(), firstId);
      await button("subject module · group", edit).click();
      await edit.getByRole("option", { name: "category", exact: true }).click();
      assert.equal(await field("subject", edit).inputValue(), "");
      await button("subject module · category", edit).click();
      await edit.getByRole("option", { name: "group", exact: true }).click();
      assert.equal(await field("subject", edit).inputValue(), groupId, "Switching back keeps the original ID");
      await field("category", edit).fill(secondId);
      await page.evaluate(() => history.pushState(history.state, "", location.href));
      await button("Browse category references", edit).click();
      await list.first().waitFor();
      await page.goBack();
      await choices.waitFor({ state: "hidden" });
      assert.ok(await edit.isVisible());
      assert.equal(await field("category", edit).inputValue(), secondId);
      assert.equal(await dialog("Unsaved changes").count(), 0);
      await button("Save record", edit).click();
      await edit.waitFor({ state: "hidden" });
      await button("Edit record").waitFor();
      assert.equal(profile().category, secondId);
      assert.deepEqual(Object.keys(requests[1]).sort(), ["category", "version"]);
      await button("Edit record").click();
      await button("Browse subject references", edit).click();
      await subject.getByText("Warehouse", { exact: true }).waitFor();
      await field("Filter this page", subject).fill("Warehouse");
      assert.equal((await post("login", limited)).status, 200);
      await subject.locator(".adm-reference-results button").first().click();
      await subject
        .getByText("Could not verify this record. Reload your access before choosing again.", { exact: true })
        .waitFor();
      assert.equal(await subject.getByText("Warehouse", { exact: true }).count(), 0);
      assert.equal(await field("Filter this page", subject).inputValue(), "");
      await page.keyboard.press("Escape");
      assert.equal(await field("subject", edit).inputValue(), groupId);
      await page.reload();
      const current = targetReads.length;
      await button("Edit record").click();
      assert.equal(await button("Browse subject references", edit).count(), 0);
      assert.equal(await button("Browse category references", edit).count(), 0);
      assert.equal(await field("subject", edit).inputValue(), groupId);
      await field("title", edit).fill("Limited change");
      await button("Save record", edit).click();
      await edit.waitFor({ state: "hidden" });
      await button("Edit record").waitFor();
      assert.equal(targetReads.length, current);
      assert.deepEqual(Object.keys(requests[2]).sort(), ["title", "version"]);
      assert.equal(profile().title, "Limited change");
      assert.equal(profile().category, secondId);
      assert.deepEqual(profile().subject, { module: "group", id: groupId });
      assert.deepEqual(failures, []);
      await stop();
      stop = undefined;
    },
  );
