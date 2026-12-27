// Exercise the two CLIs, generated APIs and the running editor against the
// same disposable database. The network matrix requires the local runner.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync, spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { cfg, db, port } = require("./env.cjs");
const ready = require("./ready.cjs");
const repo = process.env.R || path.resolve(__dirname, "../..");
const network = process.env.KP_LIVE_FIXTURE === "1";
if (network && (process.cwd() !== __dirname || !/^kpguide[0-9a-f]{8}$/.test(cfg.tag)))
  throw Error("Use the isolated verification runner");
const engines = network ? ["postgres", "mysql", "mongodb"] : ["sqlite"];
const runtimes = process.env.KIMEPOP_GO ? ["node", "go"] : ["node"];
if (network && runtimes.length !== 2) throw Error("Build the Go CLI first");
for (const runtime of runtimes)
  for (const driver of engines)
    test(
      runtime + " " + driver + " formula change, CLI review, browser repair and generated API reread",
      async (t) => {
        const go = runtime === "go";
        const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-formulas-live-"));
        t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
        const name = "kpcalc" + randomBytes(6).toString("hex");
        const root = path.join(temp, "catalog");
        const env = network
          ? db(runtime, driver, name, true)
          : {
              ...process.env,
              DB_DRIVER: driver,
              DATABASE_URL: path.join(root, "test.db"),
              NODE_ENV: "test",
              APP_ENV: "development",
              AUTH_MODE: "dev",
              LOG_LEVEL: "silent",
              KIMEPOP_MIGRATION_ACTOR: "fixture",
            };
        env.KIMEPOP_GUI_HOME = path.join(temp, "private");
        env.KIMEPOP_NODE_CLI = path.join(repo, "bin/cli.js");
        for (const key of [
          "DB_DRIVER",
          "DATABASE_URL",
          "MONGO_URI",
          "MYSQL_SERVER_PUBLIC_KEY_FILE",
          "KIMEPOP_GUI_HOME",
          "KIMEPOP_NODE_CLI",
        ])
          if (env[key]) process.env[key] = env[key];
        const bin = go ? [process.env.KIMEPOP_GO] : [process.execPath, env.KIMEPOP_NODE_CLI];
        function run(cwd, args, input) {
          const child = spawnSync(args[0], args.slice(1), {
            cwd,
            env,
            input,
            timeout: 120000,
            encoding: "utf8",
          });
          if (child.status !== 0) {
            const hint =
              /custom migration|check the formula|incompatible|regenerate|upgrade|dependency|unknown option|approval|changed since review|backfill|scope|syntax|not found|database|terminal|missing actor|invalid/i.exec(
                child.stderr || "",
              );
            throw Error("Stopped during " + args[bin.length] + " · " + (hint?.[0] || child.status));
          }
          return child.stdout;
        }
        const cli = (...args) => run(root, [...bin, ...args]);
        const review = (...args) =>
          JSON.parse(cli("migrate-fields", "ticket", "--recalculate", "--json", ...args));
        const executable = path.join(temp, "api");
        async function service(work) {
          const listen = go ? await port() : 0;
          const child = spawn(
            go ? executable : process.execPath,
            go
              ? []
              : [
                  "-e",
                  `(async()=>{
                    await require('./src/db').connectDatabase();
                    const service=require('./src/app').createApp().listen(0,'127.0.0.1',()=>process.send({port:service.address().port}));
                  })()`,
                ],
            {
              cwd: root,
              env: { ...env, HOST: "127.0.0.1", PORT: String(listen) },
              stdio: go ? "ignore" : ["ignore", "ignore", "ignore", "ipc"],
            },
          );
          try {
            const base = await ready(child, listen);
            return await work(async (method, suffix = "", body) => {
              const res = await fetch(base + "/api/v1/tickets" + suffix, {
                method,
                headers: { "Content-Type": "application/json" },
                body: body && JSON.stringify(body),
                signal: AbortSignal.timeout(12000),
              });
              assert.equal(res.status, method === "POST" ? 201 : 200);
              return (await res.json()).data;
            });
          } finally {
            if (child.exitCode === null && child.signalCode === null)
              await new Promise((ok) => {
                child.once("exit", ok);
                child.kill();
              });
          }
        }
        run(temp, [...bin, "new", "catalog", "--db", driver]);
        cli(
          "m",
          "ticket",
          "-f",
          "title:string!,units:integer!,cost:decimal(10,2)!,total:decimal(14,2),adjusted:decimal(14,2)",
          "--module-options",
          JSON.stringify({
            computed: {
              total: { op: "add", args: ["units", "cost"], version: 1 },
              adjusted: { op: "add", args: ["total", "cost"], version: 1 },
            },
          }),
        );
        cli("migrate", "create", "baseline");
        cli("migrate", "apply");
        if (go) run(root, ["go", "build", "-p", "1", "-o", executable, "."]);
        const [one, two] = await service(async (request) => [
          await request("POST", "", { title: "private operand one", units: 3, cost: "19.25" }),
          await request("POST", "", { title: "private operand two", units: 0, cost: "12.50" }),
        ]);
        assert.equal(one.total, "22.25");
        assert.equal(review().changes, 0);
        const baseline = path.join(root, "migrations", go ? "" : "kimepop", "000001-baseline.json");
        const source = fs.readFileSync(baseline);
        fs.appendFileSync(baseline, "\n");
        assert.throws(() => review(), "invalid migration chain must block repairs");
        fs.writeFileSync(baseline, source);
        const host = require(repo + "/gui/project")(root, bin);
        t.after(() => host.console.close());
        const before = host.read(),
          module = before.design.modules[0];
        module.behavior.computed.total.op = "multiply";
        module.behavior.computed.total.version = 2;
        host.apply((await host.review(before.revision, before.design)).id);
        cli("migrate", "create", "calculate");
        assert.throws(() => cli("migrate", "apply"));
        assert.throws(() => cli("migrate-fields", "ticket", "--values", "-", "--recalculate"));
        assert.throws(() => cli("migrate-fields", "ticket", "--json"));
        const plan = review();
        assert.equal(plan.changes, 2);
        assert.equal(plan.rows.length, 4);
        assert.doesNotMatch(JSON.stringify(plan), /private operand|19\.25/);
        assert.equal(plan.approval.length, 64);
        const hook = path.join(
          root,
          go ? "internal/domain/ticket/rules.go" : "src/modules/ticket/policies/ticket.policy.js",
        );
        const original = fs.readFileSync(hook);
        fs.appendFileSync(hook, "\n// custom record authorization\n");
        assert.throws(() => review("--approve", plan.approval), /custom migration/);
        fs.writeFileSync(hook, original);
        assert.equal(review().approval, plan.approval);
        const gui = require(repo + "/gui/server");
        const server = await gui({ port: "0", chooseFolder: async () => root });
        t.after(() => server.close());
        const browser = await chromium.launch();
        t.after(() => browser.close());
        const page = await browser.newPage({
          viewport: { width: 1440, height: 985 },
          reducedMotion: "reduce",
          colorScheme: go ? "dark" : "light",
        });
        page.setDefaultTimeout(8000);
        const btn = (name) => page.getByRole("button", { name, exact: true }).first();
        await page.goto("http://127.0.0.1:" + server.address().port + "/");
        for (const name of [
          "Open project",
          "Choose folder…",
          "Project tools",
          "Schema migration",
          "Recalculate formulas",
        ])
          await btn(name).click();
        const dialog = page.getByRole("dialog").last();
        await btn("Apply recalculation").waitFor();
        const body = await dialog.innerText();
        assert.ok(body.includes(one.ticketId) && body.includes(two.ticketId) && body.includes("57.75"));
        assert.doesNotMatch(body, /private operand|19\.25/);
        assert.ok(await btn("Apply recalculation").isDisabled());
        for (const width of [1440, 768, 320]) {
          await page.setViewportSize({ width, height: width === 320 ? 700 : 940 });
          await page.evaluate(
            (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
            width,
          );
          assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
          const actions = await dialog.locator("footer button").evaluateAll((buttons) =>
            buttons.map((b) => {
              const { top, bottom, height } = b.getBoundingClientRect();
              return { visible: top >= 0 && bottom <= innerHeight + 1, height };
            }),
          );
          assert.equal(actions.length, 2);
          assert.ok(
            actions.every((b) => b.visible && b.height === actions[0].height),
            "visible matched actions at " + width,
          );
          if (!network && process.env.KP_EVIDENCE)
            await page.screenshot({
              path: path.join(process.env.KP_EVIDENCE, runtime + "-formulas-" + width + ".png"),
            });
        }
        await page.getByLabel("Operator ID").fill("fixture");
        await page.getByRole("checkbox", { name: /backup/ }).check();
        let sends = 0;
        if (!network)
          await page.route("**/fields/apply", async (route) => {
            sends++;
            await route.fetch();
            await route.abort("failed");
          });
        await btn("Apply recalculation").press("Enter");
        if (!network) {
          await btn("Check status").waitFor({ timeout: 30000 });
          await page.reload();
          assert.equal(sends, 1);
        }
        await page.getByText(/2 records updated/).waitFor({ timeout: 30000 });
        await btn("Done").click();
        if (!network) {
          const url = new URL(page.url());
          url.searchParams.set("view", "formulas");
          url.searchParams.set("module", "ticket");
          await page.goto(url.href);
          await btn("Review stored results").press("Enter");
          await page.getByText(/versions are current for all 2 records/).waitFor();
          await btn("Done").click();
          assert.equal(sends, 1);
        }
        assert.throws(() => review("--approve", plan.approval), /changed since review/);
        assert.equal(review().changes, 0);
        cli("migrate", "apply");
        cli("migrate", "verify");
        if (go) run(root, ["go", "build", "-p", "1", "-o", executable, "."]);
        await service(async (request) => {
          for (const [before, total, adjusted] of [
            [one, "57.75", "77.00"],
            [two, "0.00", "12.50"],
          ]) {
            const row = await request("GET", "/" + before.ticketId);
            assert.equal(row.version, before.version + 1);
            assert.equal(row.total, total);
            assert.equal(row.adjusted, adjusted);
            assert.equal(row.metadata.formulaVersions.total, 2);
            assert.equal(row.title, before.title);
          }
        });
      },
    );
