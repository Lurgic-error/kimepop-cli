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
      runtime + " " + driver + " CSV template, CLI preview, browser commit and generated API reread",
      async (t) => {
        const go = runtime === "go";
        const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-csv-live-"));
        t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
        const name = "kpcsv" + randomBytes(6).toString("hex");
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
              /CSV row [0-9]+|CSV (?:template|input|requires)|missing|unsupported|syntax|changed since review|custom migration|database|dependency|timeout/i.exec(
                child.stderr || "",
              );
            throw Error(
              (args.includes("migrate-fields") ? "CSV operation" : "Project setup") +
                " failed " +
                (hint?.[0] || child.status),
            );
          }
          return child.stdout;
        }
        const cli = (...args) => run(root, [...bin, ...args]);
        const csv = (input, ...args) =>
          JSON.parse(run(root, [...bin, "migrate-fields", "ticket", "--csv", "-", "--json", ...args], input));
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
        cli("m", "ticket", "-f", "title:string!,units:integer,region:string");
        cli("migrate", "create", "baseline");
        cli("migrate", "apply");
        if (go) run(root, ["go", "build", "-p", "1", "-o", executable, "."]);
        const [one, two] = await service(async (request) => [
          await request("POST", "", { title: "first live record" }),
          await request("POST", "", { title: "second live record", region: "West" }),
        ]);
        const before = cli("migrate-fields", "ticket", "--csv-template");
        assert.doesNotMatch(before, /title|West|live record/);
        const cells = before.trimEnd().split(/\r?\n/);
        assert.equal(cells.length, 4);
        const input =
          cells
            .map((line, i) =>
              !i
                ? line
                : line +
                  (line.includes(",region,")
                    ? "East"
                    : line.includes(",id:" + one.ticketId + ",")
                      ? "0"
                      : "18"),
            )
            .join("\r\n") + "\r\n";
        const plan = csv(input);
        assert.equal(plan.changes, 2);
        assert.equal(plan.rows.length, 3);
        assert.equal(plan.approval.length, 64);
        assert.throws(() => csv(input.replace(",0\r\n", ",99\r\n"), "--approve", plan.approval));
        const gui = require(repo + "/gui/server");
        const server = await gui({ port: "0", chooseFolder: async () => root });
        t.after(() => server.close());
        const browser = await chromium.launch();
        t.after(() => browser.close());
        const page = await browser.newPage();
        page.setDefaultTimeout(20000);
        const btn = (name) => page.getByRole("button", { name, exact: true }).first();
        await page.goto("http://127.0.0.1:" + server.address().port + "/");
        for (const name of [
          "Open project",
          "Choose folder…",
          "Project tools",
          "Schema migration",
          "CSV corrections",
        ])
          await btn(name).click();
        const download = page.waitForEvent("download");
        await btn("Download CSV template").click();
        const csvTemplate = fs.readFileSync(await (await download).path(), "utf8");
        assert.deepEqual(csvTemplate.trimEnd().split(/\r?\n/).sort(), cells.slice().sort());
        await page
          .locator("dialog.field-flow input[type=file]")
          .setInputFiles({ name: "ticket.csv", mimeType: "text/csv", buffer: Buffer.from(input) });
        await btn("Review CSV").click();
        await page.getByText(/3 corrections across 2 records/).waitFor();
        await page.getByLabel("Operator ID").fill("fixture");
        await page.getByRole("checkbox", { name: /backup/ }).check();
        await btn("Apply backfill").click();
        await page.getByText(/2 records updated/).waitFor();
        await btn("Done").click();
        assert.throws(() => csv(input, "--approve", plan.approval), /CSV row/);
        assert.equal(cli("migrate-fields", "ticket", "--csv-template").trim().split(/\r?\n/).length, 1);
        await service(async (request) => {
          for (const [record, expected, region] of [
            [one, 0, "East"],
            [two, 18, "West"],
          ]) {
            const saved = await request("GET", "/" + record.ticketId);
            assert.equal(saved.title, record.title);
            assert.equal(saved.units, expected);
            assert.equal(saved.region, region);
            assert.equal(saved.version, record.version + 1);
          }
        });
      },
    );
