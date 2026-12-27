// Private PostgreSQL only. Test the generated service and the database separately.
const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { once } = require("node:events"),
  { execFileSync, spawn } = require("node:child_process");
test(
  "GUI native mapping enforces real ownership FKs and joint uniqueness in PostgreSQL",
  { timeout: 480000 },
  async (t) => {
    const db = await require("../../tests/fixtures/private-postgres.cjs")(t);
    const sql = (s, values) => db.sql(s, values, "kp_stock");
    await db.sql("CREATE DATABASE kp_stock");
    await sql(`CREATE SCHEMA archive;
      CREATE TABLE archive.stores(store_key text PRIMARY KEY,revision integer NOT NULL,caption text NOT NULL,private_note text);
      INSERT INTO archive.stores VALUES('a-17',3,'Existing depot','private marker');
      GRANT USAGE ON SCHEMA archive TO kp_reader;
      GRANT SELECT(store_key,revision,caption) ON archive.stores TO kp_reader;
      GRANT CREATE ON SCHEMA public TO kp_reader;`);
    const identity = async () =>
      (await sql("SELECT 'archive.stores'::regclass::oid AS oid,count(*) AS n FROM archive.stores"))[0];
    const before = await identity();
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-native-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const { moduleSpec, field } = await import("../../gui/web/design.mjs");
    const modules = [
      { ...moduleSpec("depot"), fields: [field("name", "string", true)] },
      { ...moduleSpec("warehouse"), fields: [field("name", "string", true)] },
      {
        ...moduleSpec("allocation"),
        fields: [{ ...field("warehouseId", "ref", true), arg: "warehouse" }, field("sku", "string", true)],
        behavior: { indexes: [{ fields: { warehouseId: 1, sku: 1 }, options: { unique: true } }] },
      },
    ];
    const design = {
      version: 1,
      name: "warehouse-api",
      runtime: "go",
      database: "postgres",
      nodeDatabase: "sqlite",
      enterprise: false,
      modules,
    };
    const host = await require("../../gui/server")({ port: "0", chooseFolder: null });
    t.after(() => host.close());
    const origin = "http://127.0.0.1:" + host.address().port;
    const browser = await require("playwright").chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1120, height: 780 } });
    page.setDefaultTimeout(10000);
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.goto(origin + "/?view=schema");
    await button("Save design").waitFor();
    await page.locator("#upload").setInputFiles({
      name: "stock.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(design)),
    });
    await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
    await page.waitForFunction(() => localStorage.getItem("kimepop.design.1")?.includes("warehouse-api"));
    await page.goto(origin + "/?view=indexes&module=depot");
    await button("Map existing table").click();
    for (const [key, value] of Object.entries({
      "Source schema": "archive",
      "Source table": "stores",
      "Primary key column": "store_key",
      "Version column": "revision",
      "Column for name": "caption",
    }))
      await page.getByLabel(key).fill(value);
    await button("Review mapping").click();
    await button("Use mapping").click();
    await page.waitForFunction(() => localStorage.getItem("kimepop.design.1")?.includes("store_key"));
    await page.goto(origin + "/?view=indexes&module=allocation");
    await button("Change storage").click();
    await page.getByLabel("Use relational storage", { exact: true }).check({ force: true });
    await button("Review storage").click();
    await button("Apply storage").click();
    const download = page.waitForEvent("download");
    await button("Save design").click();
    const input = path.join(temp, "stock.json");
    await (await download).saveAs(input);
    assert.equal(JSON.parse(fs.readFileSync(input)).modules[2].behavior.storage, "relational");
    let cwd = temp;
    const env = { GOWORK: "off", HOME: os.homedir(), PATH: process.env.PATH };
    const run = (cmd, ...args) =>
      execFileSync(cmd, args, {
        cwd,
        env:
          cmd === process.env.KIMEPOP_GO ? { ...env, KIMEPOP_NODE_CLI: process.env.KIMEPOP_NODE_CLI } : env,
        stdio: "pipe",
        timeout: 180000,
      });
    run(process.env.KIMEPOP_GO, "build-design", input, "-o", "native.zip");
    run("unzip", "-q", "native.zip");
    cwd = path.join(temp, design.name);
    run("go", "build", "-o", "../warehouse", ".");
    const socket = require("node:net").createServer().listen(0, "127.0.0.1");
    await once(socket, "listening");
    const port = socket.address().port;
    socket.close();
    const base = "http://127.0.0.1:" + port;
    async function start(expectFailure = false) {
      const child = spawn("../warehouse", [], {
        cwd,
        env: {
          ...env,
          APP_ENV: "development",
          AUTH_MODE: "dev",
          HOST: "127.0.0.1",
          PORT: String(port),
          DB_DRIVER: "postgres",
          DATABASE_URL: db.uri("kp_stock", "kp_reader") + "?sslmode=disable",
        },
        stdio: "ignore",
      });
      const stop = async () => {
        if (child.exitCode === null && child.signalCode === null) {
          const end = once(child, "exit");
          child.kill();
          await end;
        }
      };
      t.after(stop);
      for (let i = 0; i < 160; i++) {
        if (expectFailure && child.exitCode !== null) {
          assert.notEqual(child.exitCode, 0);
          return;
        }
        assert.equal(child.exitCode, null);
        try {
          if ((await fetch(base + "/health")).ok) return stop;
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw Error("Generated PostgreSQL service did not start");
    }
    const api = async (route, data, status = 201) => {
      const res = await fetch(base + "/api/v1/" + route, {
        method: data ? "POST" : "GET",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      assert.equal(res.status, status, route + " HTTP " + res.status);
      return (await res.json()).data;
    };
    const stop = await start();
    const depot = await api("depots/a-17", undefined, 200);
    assert.equal(depot.name, "Existing depot");
    assert.equal(depot.version, 3);
    assert.equal(depot.depotId, "a-17");
    assert.doesNotMatch(JSON.stringify(await api("depots", undefined, 200)), /private marker|private_note/);
    const denied = await fetch(base + "/api/v1/depots", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"name":"denied"}',
    });
    assert.ok([404, 405].includes(denied.status));
    await sql("UPDATE archive.stores SET caption='Renamed',revision=4");
    assert.equal((await api("depots/a-17", undefined, 200)).name, "Renamed");
    assert.deepEqual(await identity(), before);
    const a = await api("warehouses", { name: "Depot A" }),
      b = await api("warehouses", { name: "Depot B" });
    const row = { warehouseId: a.warehouseId, sku: "Q1" };
    const one = await api("allocations", row);
    await api("allocations", { ...row, warehouseId: b.warehouseId });
    await api("allocations", { ...row, warehouseId: "unknown" }, 422);
    await api("allocations", row, 409);
    await assert.rejects(
      sql('UPDATE kp_native_allocation SET "warehouseId"=$1 WHERE id=$2', ["missing", one.allocationId]),
      /23503/,
    );
    await assert.rejects(
      sql('UPDATE kp_native_allocation SET "warehouseId"=$1 WHERE id=$2', [b.warehouseId, one.allocationId]),
      /23505/,
    );
    assert.equal((await sql("SELECT count(*) AS n FROM kp_native_allocation"))[0].n, "2");
    await stop();
    run(process.env.KIMEPOP_GO, "generate");
    run("go", "build", "-o", "../warehouse", ".");
    const finish = await start();
    assert.equal((await api("depots/a-17", undefined, 200)).version, 4);
    assert.deepEqual(await identity(), before);
    assert.equal((await api("allocations/" + one.allocationId, undefined, 200)).warehouseId, a.warehouseId);
    await finish();
    await sql("GRANT UPDATE(caption) ON archive.stores TO kp_reader");
    assert.equal(await start(true), undefined, "A writable source must stop startup");
    await sql("REVOKE UPDATE(caption) ON archive.stores FROM kp_reader");
    await sql("ALTER TABLE archive.stores ALTER COLUMN caption DROP NOT NULL");
    assert.equal(await start(true), undefined, "Unexpected nullability must stop startup");
    assert.deepEqual(await identity(), before);
    console.log(db.version, "foreign key 23503, unique 23505, 2 rows, restart OK");
    run("go", "mod", "verify");
    run("go", "build", "./...");
    run("go", "vet", "./...");
    run("go", "test", "-race", "-count=1", "./...");
  },
);
