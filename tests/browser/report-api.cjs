const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { unzipSync } = require("fflate");
const host = require("../../gui/server");
const { browserType } = require("./fixture-engine.cjs");

// Offline source checks. No generated service or database needs to run.
for (const workspace of [true, false])
  test(
    (workspace ? "Mixed workspace" : "Single Node service") +
      " exports only the selected generated API catalogue",
    {
      skip: process.env.KP_OPERATIONS_LIVE !== "1" || (workspace && !process.env.KIMEPOP_GO),
      timeout: 150000,
    },
    async (t) => {
      const { plan } = await import("../../gui/web/design.mjs");
      const { architectureFor } = await import("../../gui/web/project-model.mjs");
      const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-api-reference-")));
      const root = path.join(temp, "dispatch"),
        previous = process.env;
      const evidence = previous.KP_EVIDENCE,
        axe = previous.KP_AXE;
      const field = (name) => ({ name, type: "string", required: true, array: false, arg: "" });
      const design = {
        version: 1,
        name: "dispatch",
        database: "sqlite",
        nodeDatabase: "sqlite",
        runtime: workspace ? "go" : "node",
        enterprise: false,
        modules: [
          {
            name: "order",
            domain: "",
            fields: [field("title")],
            statuses: [],
            behavior: { basePath: "shipments", permissions: { read: "dispatch:read" } },
          },
        ],
      };
      if (workspace) {
        design.iam = "standalone";
        design.iamRuntime = "node";
        design.modules.push({
          name: "invoice",
          service: "ledger",
          domain: "",
          fields: [field("label")],
          statuses: [],
        });
        design.serviceProfiles = [{ name: "ledger", runtime: "node", database: "sqlite" }];
      }
      design.architecture = architectureFor(design);
      design.architecture.requirements = [
        {
          id: "ORDER-1",
          service: "dispatch",
          module: "order",
          owner: "Operations",
          workflow: "",
          rule: "",
          test: "",
          operation: "list",
          criteria: "Inspect the signed-in order list.",
        },
      ];
      const browser = await browserType.launch();
      process.env = Object.fromEntries(
        Object.entries(previous).filter(([k]) =>
          /^(HOME|PATH|USER|TMPDIR|GOMAXPROCS|GOFLAGS|GOCACHE|GOMODCACHE|GOPROXY|NODE_PATH|KIMEPOP_GO|KIMEPOP_NODE_CLI)$/.test(
            k,
          ),
        ),
      );
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(temp, "private"),
        AUTH_MODE: "jwt",
        APP_ENV: "test",
        NODE_ENV: "test",
      });
      let server;
      t.after(async () => {
        await browser.close();
        if (server) await new Promise((resolve) => server.close(resolve));
        process.env = previous;
        fs.rmSync(temp, { recursive: true, force: true });
      });
      server = await host({ port: 0, chooseFolder: async () => root });
      const origin = "http://127.0.0.1:" + server.address().port;
      const post = async (url, body = {}, session = "") => {
        const result = await fetch(origin + url, {
          method: "POST",
          headers: {
            origin,
            connection: "close",
            "x-kimepop-session": session,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
        assert.equal(result.status, 200, url);
        return url === "/generate" ? unzipSync(new Uint8Array(await result.arrayBuffer())) : result.json();
      };
      const zip = await post("/generate", plan(design));
      for (const [file, bytes] of Object.entries(zip)) {
        const target = path.resolve(temp, file);
        assert.ok(target.startsWith(root + path.sep));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
      }
      const names = workspace ? ["dispatch", "ledger", "identity"] : ["dispatch"];
      const prefix = (name) =>
        name === "identity" ? "/accounts/v2" : name === "ledger" ? "/finance/v8" : "/sales/v4";
      for (const name of names) {
        const app = workspace ? path.join(root, "services", name) : root;
        fs.writeFileSync(
          path.join(app, ".env"),
          "API_PREFIX=" + prefix(name) + "\nSERVICE_PURPOSE=private-purpose\n",
          { mode: 0o600 },
        );
      }
      const { session } = await post("/choose");
      const current = await post("/project", {}, session);
      const expected = {};
      for (const name of names) {
        const grant = workspace
          ? (await post("/service", { revision: current.revision, name }, session)).session
          : session;
        const info = await post("/admin", { action: "describe" }, grant);
        assert.equal(info.reportSource, undefined);
        const source = await post("/admin", { action: "describe", report: true }, grant);
        assert.deepEqual(source.reportSource, {
          name,
          runtime: workspace && name === "dispatch" ? "go" : "node",
          prefix: prefix(name),
        });
        assert.equal(source.host || null, null);
        expected[name] = info;
      }
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(12000);
      if (axe) await page.addInitScript({ path: axe });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      const route = workspace ? "workspace&map=architecture" : "architecture";
      await page.goto(
        origin +
          "/?view=" +
          route +
          "&catalogue=documentation&projectId=" +
          design.architecture.project.id +
          "#project=" +
          session,
      );
      const area = page.locator(".project-catalogue");
      const button = (name) => area.getByRole("button", { name, exact: true });
      const download = async (name) => {
        const wait = page.waitForEvent("download");
        await button("Download " + name).click();
        return fs.readFileSync(await (await wait).path(), "utf8");
      };
      await button("Prepare report").press("Enter");
      await button("Download JSON").waitFor();
      const raw = await download("JSON"),
        report = JSON.parse(raw);
      const section = (title) => {
        const data = report.sections.find((s) => s.title === title);
        assert.ok(data, title);
        return data.body.map((row) => Object.fromEntries(data.head.map((key, i) => [key, row[i]])));
      };
      const routes = section("API reference");
      assert.equal(routes.length, report.counts.endpoints);
      await area
        .getByText(/generated routes/)
        .first()
        .waitFor();
      assert.equal(report.counts.observations, 0);
      assert.doesNotMatch(raw, /archiveScope|[?&]session=|private-purpose|127\.0\.0\.1|Bearer |JWT_SECRET/);
      for (const name of names) {
        const sources = section("API coverage").filter((s) => s.Service === name);
        assert.equal(sources.length, 1);
        assert.equal(sources[0].Prefix, prefix(name));
        assert.equal(sources[0]["Source revision"], expected[name].revision);
        const group = routes.filter((r) => r.Service === name);
        assert.deepEqual(
          group.map((r) => r.Method + " " + r.Path).sort(),
          expected[name].routes.map((r) => r.id).sort(),
        );
        assert.ok(group.length > 1);
        // The directory uses the canonical source prefix. The report shows
        // the configured mount and must still identify the same operation.
        const directory = require("../../gui/architecture").operationDirectory(
          design.architecture.resources, name, expected[name].routes.map(r=>({
            ...r, path:"/api/v1"+r.path.slice(prefix(name).length),
          })),
        );
        const ids = new Map(directory.map(r=>[r.id,r.operationKey]));
        for (const row of group) {
          const expectedID = ids.get(row.Method+" "+row.Path);
          assert.equal(row["Operation ID"], expectedID || "");
          if (name !== "identity") assert.ok(expectedID);
        }
        if (name === "identity") {
          assert.ok(group.some((r) => r.Module === "users"));
          assert.ok(group.some((r) => r.Module === "roles"));
        }
      }
      assert.ok(
        routes.some(
          (r) =>
            r.Path === "/sales/v4/shipments/{orderId}" &&
            r.Permission === "dispatch:read" &&
            r.Method === "GET",
        ),
      );
      assert.ok(
        routes.some(
          (r) =>
            r.Path === "/sales/v4/shipments" &&
            r.Method === "POST" &&
            r.Body.includes("title (string, required)"),
        ),
      );
      if (workspace) {
        assert.ok(
          routes.some(
            (r) =>
              r.Path === "/finance/v8/invoices" &&
              r.Method === "POST" &&
              r.Body.includes("label (string, required)"),
          ),
        );
        assert.doesNotMatch(
          JSON.stringify(routes.filter((r) => r.Service === "identity")),
          /password|secret|authorization/i,
        );
      }
      for (const type of ["HTML", "Markdown"]) {
        const text = await download(type);
        assert.match(text, /Operation ID/);
        const order = design.architecture.resources.find(r=>r.service==="dispatch"&&r.name==="order");
        assert.ok(text.includes(order.id+"/GET/{}"));
        assert.match(text, /\/sales\/v4\/shipments/);
        assert.doesNotMatch(text, /private-purpose|127\.0\.0\.1|archiveScope|Bearer /);
        if (workspace && type === "HTML") {
          const preview = await browser.newPage({
            viewport: { width: 320, height: 850 },
            colorScheme: "dark",
            reducedMotion: "reduce",
          });
          await preview.setContent(text);
          await preview.evaluate(() => (document.documentElement.style.fontSize = "200%"));
          const ref = preview.getByRole("region", { name: "API reference", exact: true });
          await ref.getByRole("columnheader",{name:"Operation ID",exact:true}).waitFor();
          const operation = ref.getByText(order.id+"/GET/{}",{exact:true});
          await operation.scrollIntoViewIfNeeded();
          if(evidence)await preview.screenshot({path:path.join(evidence,"operation-id-mobile.png")});
          assert.equal(await ref.locator("tbody tr").count(), routes.length);
          assert.ok(await preview.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
          await ref.focus();
          assert.ok(await ref.evaluate((el) => document.activeElement === el && el.tabIndex === 0));
          await preview.close();
        }
      }
      if (workspace) {
        for (const [width, colorScheme, forcedColors] of [
          [1440, "light", "none"],
          [768, "light", "active"],
          [320, "dark", "none"],
        ]) {
          await page.setViewportSize({ width, height: 850 });
          await page.emulateMedia({ colorScheme, forcedColors, reducedMotion: "reduce" });
          await page.evaluate(
            (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"),
            width,
          );
          await area
            .getByText(/generated routes/)
            .first()
            .scrollIntoViewIfNeeded();
          assert.ok(
            await area.evaluate((n) =>
              [n, ...n.querySelectorAll(".catalogue-results,.catalogue-actions")].every(
                (el) => el.scrollWidth <= el.clientWidth + 1,
              ),
            ),
          );
          const heights = await area
            .getByRole("button", { name: /^Download / })
            .evaluateAll((items) => items.map((b) => b.offsetHeight));
          assert.equal(heights.length, 4);
          assert.equal(new Set(heights).size, 1);
          if (axe && forcedColors === "none") {
            const violations = await area.evaluate(async (node) =>
              (
                await window.axe.run(node, {
                  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
                })
              ).violations.map((v) => v.id),
            );
            assert.deepEqual(violations, []);
          }
          if (evidence) await page.screenshot({ path: path.join(evidence, "report-" + width + ".png") });
        }
      }
      let release, arrive, sent;
      const wait = new Promise((resolve) => (release = resolve));
      const arrived = new Promise((resolve) => (arrive = resolve));
      const delivered = new Promise((resolve) => (sent = resolve));
      let captured = 0;
      await page.route("**/admin", async (r) => {
        if (!r.request().postDataJSON().report) return r.continue();
        captured++;
        const response = await r.fetch({ maxRetries: 0 });
        arrive();
        await wait;
        await r.fulfill({ response });
        sent();
      });
      await button("Prepare report").press("Enter");
      await Promise.race([
        arrived,
        area
          .getByText("Report unavailable", { exact: true })
          .waitFor()
          .then(() => {
            throw Error("Source reference could not be loaded");
          }),
      ]);
      try {
        assert.equal(
          await button("Cancel report").count(),
          1,
          "Allow cancellation during a slow service read",
        );
        await button("Cancel report").press("Enter");
        await area.getByText(/Report cancelled/).waitFor();
        assert.ok(await button("Prepare report").evaluate((b) => document.activeElement === b));
      } finally {
        release();
        await delivered;
        await page.unroute("**/admin");
      }
      assert.equal(captured, 1);
      assert.equal(await button("Download JSON").count(), 0);
      let blocked = 0;
      await page.route("**/admin", (r) => {
        if (!r.request().postDataJSON().report) return r.continue();
        blocked++;
        return r.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({ error: "private-reason" }),
        });
      });
      await button("Prepare report").click();
      await area.getByText("Report unavailable", { exact: true }).waitFor();
      assert.equal(blocked, 1);
      assert.equal(await button("Download JSON").count(), 0);
      assert.doesNotMatch(await area.innerText(), /private-reason/);
      assert.deepEqual(errors, []);
    },
  );
