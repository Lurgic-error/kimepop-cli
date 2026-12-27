// Local generated-service acceptance. Nothing in the extracted source is rewritten.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events"),
  net = require("node:net");
const test = require("node:test");
const cli = process.env.KIMEPOP_GO;
const { chromium } = require("playwright");
const host = require("../../gui/server");
const unzip = (f) => require("fflate").unzipSync(fs.readFileSync(f));
async function port() {
  const s = net.createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const n = s.address().port;
  s.close();
  return n;
}
function extract(files, dir, root) {
  for (const [key, bytes] of Object.entries(files)) {
    const p = path.resolve(dir, key);
    assert.ok(p === root || p.startsWith(root + path.sep));
    if (key.endsWith("/")) continue;
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, bytes);
  }
}
async function serve(dir, env, work) {
  const begin = performance.now(),
    p = await port(),
    base = "http://127.0.0.1:" + p;
  const child = spawn(path.join(dir, "service"), [], {
    cwd: dir,
    env: { ...env, PORT: String(p), HOST: "127.0.0.1" },
    stdio: "ignore",
  });
  try {
    for (let i = 0; i < 150; i++) {
      assert.equal(child.exitCode, null, "generated process failed to start");
      try {
        await fetch(base + "/health");
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    console.log("startup ms", Math.round(performance.now() - begin));
    await work(async (method, url, data, status) => {
      const response = await fetch(base + "/api/v1/" + url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: data ? JSON.stringify(data) : undefined,
      });
      const body = await response.json();
      console.log(method, url.split("/")[0], response.status, body.error?.code || "");
      assert.ok(
        [status].flat().includes(response.status),
        method +
          " " +
          url.split("/")[0] +
          " expected " +
          status +
          " received " +
          response.status +
          " " +
          body.error?.code,
      );
      return body.data;
    }, base);
  } finally {
    if (child.exitCode == null) {
      const ended = once(child, "exit");
      child.kill();
      await ended;
    }
  }
}
test(
  "confirmed inventory rules and relationships survive GUI, CLI, upgrade and API restart",
  { timeout: 420000 },
  async (t) => {
    assert.ok(cli);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-independent-")),
      root = path.join(dir, "inventory-api");
    if (process.env.KP_KEEP_EXAMPLE) fs.writeFileSync(process.env.KP_KEEP_EXAMPLE, dir);
    else t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const hostServer = await host({ port: "0", chooseFolder: async () => root });
    t.after(() => hostServer.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1120, height: 780 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(20000);
    const b = (name) => page.getByRole("button", { name, exact: true }),
      label = (name) => page.getByLabel(name, { exact: true });
    const download = async (name, file) => {
      const pending = page.waitForEvent("download", { timeout: 120000 });
      await b(name).click();
      await (await pending).saveAs(path.join(dir, file));
    };
    await page.goto("http://127.0.0.1:" + hostServer.address().port + "/?view=schema");
    for (const [field, description] of [
      ["stock", "Warehouse count"],
      ["price", "Unit selling price"],
    ]) {
      await b("Configure product." + field).click();
      await label("Minimum").fill("100");
      await label("Maximum").fill("25");
      await b("Apply settings").click();
      const issue = page.getByRole("dialog").locator('[role="alert"]');
      assert.match(await issue.innerText(), /Minimum cannot/);
      await label("Maximum").fill("250");
      assert.equal(await issue.innerText(), "");
      await label("Description").fill(description);
      await page.getByText("Indexed", { exact: true }).click();
      await b("Apply settings").click();
      await b("Configure product." + field).click();
      await label("Maximum").fill("280");
      await page.keyboard.press("Escape");
      await b("Keep editing").click();
      assert.equal(await label("Maximum").inputValue(), "280");
      await page.keyboard.press("Escape");
      await b("Discard changes").click();
    }
    for (const to of ["category", "supplier"]) {
      await b("Connect from product").press("Enter");
      await b("Connect product to " + to).press("Enter");
      const dialog = page.getByRole("dialog", { name: "Add relationship" });
      if (to === "supplier") {
        await dialog.getByText("Array", { exact: true }).click();
        await b("On archive · Default (allow)").press("Enter");
        await page.getByRole("option", { name: "Restrict", exact: true }).press("Enter");
      }
      await b("Suggest field name").click();
      await dialog.getByRole("button", { name: "Add relationship", exact: true }).click();
      await page.waitForFunction(
        (key) => document.activeElement?.getAttribute("aria-label") === key,
        "Configure product." + to + (to === "category" ? "Id" : "Ids"),
      );
    }
    await page.goto("http://127.0.0.1:" + hostServer.address().port + "/?module=category&view=indexes");
    await b("Change storage").click();
    await label("Use relational storage").check({ force: true });
    await b("Review storage").click();
    await b("Apply storage").click();
    await page.goto("http://127.0.0.1:" + hostServer.address().port + "/?module=category&view=endpoints");
    await b("Design portal").click();
    await label("Publish register").check({ force: true });
    await label("Register title").fill("Product categories");
    await label("Show register dashboard").check({ force:true, timeout:4000 });
    await label("Allow register administration").check({force:true});
    await label("Application name").fill("Workshop inventory");
    await b("Preview portal").click();
    await page.getByRole("dialog",{name:"Portal preview"}).getByText("Workshop inventory",{exact:true}).waitFor();
    await b("Close preview").click();
    await b("Review portal").click();
    await b("Apply portal").click();
    await download("Save design", "input.json");
    const category = JSON.parse(fs.readFileSync(path.join(dir, "input.json"))).modules.find(
      (m) => m.name === "category",
    );
    assert.equal(category.behavior.storage, "relational");
    assert.equal(category.behavior.portal.dashboard,true);
    assert.equal(category.behavior.portal.administration,true);
    assert.equal(category.behavior.portal.application,"Workshop inventory");
    assert.equal(category.behavior.portal.title, "Product categories");
    await page.locator("#upload").setInputFiles(path.join(dir, "input.json"));
    await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
    await page.reload();
    await b("Generate project").waitFor();
    const before = performance.now();
    await download("Generate project", "gui.zip");
    console.log("GUI generation ms", Math.round(performance.now() - before));
    const files = unzip(path.join(dir, "gui.zip"));
    const env = {
      PATH: process.env.PATH,
      HOME: os.homedir(),
      GOWORK: "off",
      APP_ENV: "development",
      AUTH_MODE: "dev",
      DB_DRIVER: "sqlite",
      DATABASE_URL: path.join(dir, "private.db"),
    };
    const run = (...args) =>
      execFileSync(args[0], args.slice(1), { cwd: root, env, stdio: "pipe", timeout: 180000 });
    for (let i = 1; i <= 2; i++) {
      execFileSync(cli, ["build-design", "input.json", "-o", "cli" + i + ".zip"], {
        cwd: dir,
        stdio: "pipe",
        timeout: 120000,
      });
      const other = unzip(path.join(dir, "cli" + i + ".zip"));
      assert.deepEqual(Object.keys(other).sort(), Object.keys(files).sort());
      const changed = Object.keys(files).filter((f) => Buffer.compare(files[f], other[f]) !== 0);
      console.log(
        "ZIP entries",
        Object.keys(files).length,
        "differences",
        changed.length,
        changed.slice(0, 4),
      );
      assert.deepEqual(changed, []);
    }
    extract(files, dir, root);
    const hook = () => fs.readFileSync(path.join(root, "internal/modules/product/hooks.go"));
    const original = hook();
    const build = () => run("go", "build", "-mod=readonly", "-o", "../service", ".");
    build();
    const suppliers = [];
    let id, product;
    await serve(dir, env, async (request) => {
      for (const name of ["North", "South"])
        suppliers.push((await request("POST", "suppliers", { name }, 201)).supplierId);
      const cat = await request("POST", "categories", { name: "Parts" }, 201);
      product = {
        name: "Sample",
        sku: "ONE",
        price: 100,
        stock: 100,
        categoryId: cat.categoryId,
        supplierIds: suppliers,
      };
      await request("POST", "products", { ...product, price: 99 }, 400);
      await request("POST", "products", { ...product, price: 251 }, 400);
      await request("POST", "products", { ...product, stock: 99 }, 400);
      await request("POST", "products", { ...product, stock: 251 }, 400);
      await request(
        "POST",
        "products",
        { ...product, supplierIds: [...suppliers, require("node:crypto").randomUUID()] },
        [400, 404, 422],
      );
      id = (await request("POST", "products", product, 201)).productId;
      await request("PATCH", "products/" + id, { stock: 250, price: 250 }, 200);
      await request("PATCH", "suppliers/" + suppliers[0] + "/archive", { reason: "retire" }, [400, 409, 422]);
    });
    await b("Close").click();
    await b("Open project").click();
    await b("Choose folder…").click();
    await b("Review changes").waitFor();
    await b("Schema").click();
    for (const field of ["price", "stock"]) {
      await b("Configure product." + field).click();
      assert.equal(await label("Maximum").inputValue(), "250");
      await label("Maximum").fill("280");
      await b("Apply settings").click();
    }
    await b("Review changes").click();
    await b("Apply changes").click({ timeout: 120000 });
    await b("Done").click({ timeout: 120000 });
    assert.deepEqual(hook(), original);
    for (let i = 0; i < 2; i++) run(cli, "generate");
    assert.deepEqual(hook(), original);
    build();
    await serve(dir, env, async (request, base) => {
      const stored = await request("GET", "products/" + id, null, 200);
      assert.equal(stored.stock, 250);
      assert.equal(stored.price, 250);
      await request("PATCH", "products/" + id, { price: 281 }, 400);
      await request("PATCH", "products/" + id, { price: 251 }, 200);
      assert.equal((await request("GET", "products/" + id, null, 200)).price, 251);
      assert.deepEqual(stored.supplierIds, suppliers);
      await request("PATCH", "products/" + id, { stock: 281 }, 400);
      await request("PATCH", "products/" + id, { stock: 251, supplierIds: suppliers.slice(1) }, 200);
      await request("PATCH", "suppliers/" + suppliers[0] + "/archive", { reason: "retire" }, 200);
      await page.goto(base + "/portal");
      await page.getByRole("heading", { name: "Product categories", exact: true }).waitFor();
      await page.locator("header").getByText("Workshop inventory",{exact:true}).waitFor();
      await page.getByRole("region",{name:"Register summary"}).getByText("1 matching record",{exact:true}).waitFor();
      await b("Parts").click();
      await label("name").fill("Tools");
      await b("Save changes").click();
      await b("Tools").waitFor();
      assert.equal((await request("GET", "categories/" + product.categoryId, null, 200)).name, "Tools");
      await b("New record").click();
      await label("name").fill("Lighting");
      await b("Create record").click();
      await b("Lighting").waitFor();
      await b("Tools").click();
      await label("name").fill("Stale draft");
      await request("PATCH", "categories/" + product.categoryId, { code: "TOOLS" }, 200);
      await b("Save changes").click();
      await page.getByText(/record changed/i).waitFor();
      assert.equal(await label("name").inputValue(), "Stale draft");
      await b("Close").click();
      await b("Discard edits").click();
      assert.equal((await request("GET", "categories/" + product.categoryId, null, 200)).name, "Tools");
      console.log("stale draft retained, second write rejected");
      const collection = base + "/api/v1/categories";
      let attempt;
      await page.route(
        collection,
        async (route) => {
          attempt = route.request().headers()["x-kimepop-attempt"];
          const committed = await route.fetch();
          assert.equal(committed.status(), 201);
          await route.abort("failed");
        },
        { times: 1 },
      );
      await b("New record").click();
      await label("name").fill("Insulation");
      await b("Create record").click();
      await b("Check status").waitFor({ timeout: 3000 });
      assert.ok(attempt);
      assert.equal(await page.locator("#receipt-code").innerText({timeout:3000}),attempt);
      const other=await browser.newPage();
      await other.goto(base+"/portal");
      await other.getByRole("button",{name:"Find a receipt"}).click();
      const code=other.getByLabel("Receipt code",{exact:true});
      await code.fill("x");
      const lookup=other.getByRole("button",{name:"Look up receipt",exact:true});
      await lookup.click();
      await other.getByText(/Enter the 32/).waitFor();
      await code.fill(attempt);
      await lookup.click();
      await other.getByText("Write confirmed.",{exact:true}).waitFor();
      await other.close();
      await page.reload();
      await b("Check status").click();
      await page.getByText(/Write confirmed/).waitFor({ timeout: 3000 });
      await b("Insulation").waitFor();
      const retry = await fetch(collection, {
        method: "POST",
        headers: { "X-Kimepop-Attempt": attempt, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Extra" }),
      });
      assert.equal(retry.status, 409);
      const list = await request("GET", "categories", null, 200);
      assert.equal(list.filter((v) => v.name === "Insulation").length, 1);
      assert.ok(!list.find((v) => v.name === "Extra"));
      console.log("lost response reconciled after reload, replay 409, exactly one row");
      let lateID;
      await page.route(
        collection,
        async (route) => {
          lateID = route.request().headers()["x-kimepop-attempt"];
          await route.abort("failed");
        },
        { times: 1 },
      );
      await page.route(base + "/portal/check", (route) => route.abort("failed"), { times: 1 });
      await b("New record").click();
      await label("name").fill("Cables");
      await b("Create record").click();
      await b("Check status").click();
      await page.getByText(/Status unavailable/).waitFor();
      await b("Check status").click();
      await page.getByText(/No write committed/).waitFor();
      assert.equal(await label("name").inputValue(), "Cables");
      const late = await fetch(collection, {
        method: "POST",
        headers: { "X-Kimepop-Attempt": lateID, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Cables" }),
      });
      assert.equal(late.status, 409);
      await b("Create record").click();
      await b("Cables").waitFor();
      assert.equal(
        (await request("GET", "categories", null, 200)).filter((v) => v.name === "Cables").length,
        1,
      );
      console.log("closed uncommitted attempt, late request 409, safe retry once");
      await require("./register-layout.cjs")(page);
    });
    const jwt = require("jsonwebtoken"),
      secret = require("node:crypto").randomBytes(48).toString("hex");
    await serve(dir, { ...env, AUTH_MODE: "jwt", JWT_SECRET: secret }, async (_, base) => {
      async function verifyAccess(path, permissions, expected, method = "GET") {
        const headers = {};
        if (permissions)
          headers.authorization =
            "Bearer " + jwt.sign({ userId: "reader", permissions }, secret, { expiresIn: "2m" });
        const response = await fetch(base + path, { method, headers });
        assert.equal(response.status, expected);
        console.log("portal access", method, expected);
        return response.json();
      }
      await verifyAccess("/portal/check", null, 401, "POST");
      await verifyAccess("/portal/check", ["category:read"], 403, "POST");
      await verifyAccess("/portal/registers", null, 401);
      await verifyAccess("/portal/registers", ["product:read"], 403);
      const { data } = await verifyAccess("/portal/registers", ["category:read"], 200);
      assert.equal(data.length, 1);
      assert.equal(data[0].administration,false);
      await verifyAccess("/portal/administration/category", ["category:read"], 403);
      await verifyAccess("/portal/administration/category", ["category:portalAdmin"], 403);
      const admin=["category:read","category:portalAdmin"];
      const info=await verifyAccess("/portal/administration/category",admin,200);
      assert.deepEqual(info.data.columns,category.behavior.portal.columns);
      await verifyAccess("/api/v1/categories/"+product.categoryId,admin,403,"PATCH");
      assert.equal(data[0].edit, false);
      assert.equal(data[0].create, false);
      await verifyAccess("/api/v1/categories/" + product.categoryId, ["category:read"], 403, "PATCH");
    });
    run("go", "build", "./...");
    run("go", "mod", "verify");
    run("go", "vet", "./...");
    run("go", "test", "-race", "-count=1", "./...");
  },
);

test(
  "record creator scope survives a portable design and filters signed callers",
  { timeout: 300000 },
  async (t) => {
    const h = await host({ port: "0", chooseFolder: null });
    t.after(() => h.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1120, height: 780 } });
    page.setDefaultTimeout(7000);
    const b = (name) => page.getByRole("button", { name, exact: true });
    const origin = "http://127.0.0.1:" + h.address().port;
    const { field, moduleSpec } = await import("../../gui/web/design.mjs");
    const design = {
      version: 1,
      name: "notebook",
      runtime: "go",
      database: "sqlite",
      enterprise: false,
      nodeDatabase: "sqlite",
      modules: [{ ...moduleSpec("note"), fields: [field("title", "string", true)] }],
    };
    await page.goto(origin + "/?view=schema");
    await b("Save design").waitFor();
    await page.locator("#upload").setInputFiles({
      name: "notes.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(design)),
    });
    await page.getByRole("dialog").getByRole("button", { name: "Open design", exact: true }).click();
    await page.goto(origin + "/?view=permissions&module=note");
    await b("Edit record access").click();
    await page.getByLabel("Limit records to their creator", { exact: true }).check();
    await b("Review access").click();
    await b("Apply access").click();
    await page.reload();
    await page.getByText("Creator only", { exact: true }).waitFor();
    const dl = page.waitForEvent("download");
    await b("Save design").click();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-owner-")),
      cwd = path.join(dir, design.name);
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "input.json");
    await (await dl).saveAs(file);
    assert.equal(JSON.parse(fs.readFileSync(file)).modules[0].behavior.recordScope, "creator");
    execFileSync(cli, ["build-design", file, "-o", "out.zip"], { cwd: dir, stdio: "pipe" });
    extract(unzip(path.join(dir, "out.zip")), dir, cwd);
    const env = { HOME: os.homedir(), PATH: process.env.PATH, GOWORK: "off" };
    const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, env, stdio: "pipe", timeout: 180000 });
    run(cli, "doctor", "--strict");
    run("go", "build", "-o", "../service", ".");
    const secret = require("node:crypto").randomBytes(45).toString("hex");
    await serve(
      dir,
      {
        ...env,
        APP_ENV: "development",
        JWT_SECRET: secret,
        DB_DRIVER: "sqlite",
        DATABASE_URL: path.join(dir, "notes.db"),
      },
      async (_, base) => {
        const api = async (who, method, suffix, status, body) => {
          const token = require("jsonwebtoken").sign({ userId: who, permissions: ["note:*"] }, secret, {
            expiresIn: "5m",
          });
          const res = await fetch(base + "/api/v1/notes" + suffix, {
            method,
            headers: { authorization: "Bearer " + token, "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          console.log(who, method, res.status);
          assert.ok([status].flat().includes(res.status));
          return (await res.json()).data;
        };
        const row = await api("maker", "POST", "", 201, { title: "private" });
        const suffix = "/" + row.noteId;
        assert.equal((await api("maker", "GET", suffix, 200)).title, "private");
        assert.deepEqual(await api("other", "GET", "", 200), []);
        await api("other", "GET", suffix, [403, 404]);
        await api("other", "PATCH", suffix, [403, 404], { title: "wrong" });
        assert.equal((await api("maker", "GET", suffix, 200)).title, "private");
      },
    );
    run("go", "mod", "verify");
    run("go", "build", "./...");
    run("go", "vet", "./...");
    run("go", "test", "-race", "-count=1", "./...");
  },
);

test(
  "the stored decision boundary governs real writes after regeneration and restart",
  { timeout: 420000 },
  async (t) => {
    const { field, moduleSpec } = await import("../../gui/web/design.mjs");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-ranges-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const row = (op, value) => ({ all: [{ field: "quantity", op, value }] });
    const rule = {
      id: "positive",
      onWrite: true,
      match: "unique",
      outcomes: ["deny", "allow"],
      condition: { any: [row("lte", "0"), row("gte", "1")] },
    };
    const policy = { version: 1, rules: [rule] };
    const design = {
      version: 1,
      name: "requests",
      runtime: "go",
      database: "sqlite",
      nodeDatabase: "sqlite",
      enterprise: false,
      modules: [
        {
          ...moduleSpec("entry"),
          fields: [field("quantity", "integer", true)],
          behavior: { workflowPolicy: policy },
        },
      ],
    };
    const env = {
      HOME: os.homedir(),
      PATH: process.env.PATH,
      GOWORK: "off",
      APP_ENV: "development",
      AUTH_MODE: "dev",
      DB_DRIVER: "sqlite",
      DATABASE_URL: path.join(dir, "records.db"),
    };
    const generate = (version) => {
      const folder = path.join(dir, version);
      fs.mkdirSync(folder);
      const root = path.join(folder, design.name);
      fs.writeFileSync(path.join(folder, "design.json"), JSON.stringify(design));
      execFileSync(cli, ["build-design", "design.json", "-o", "out.zip"], {
        cwd: folder,
        stdio: "pipe",
        timeout: 120000,
      });
      extract(unzip(path.join(folder, "out.zip")), folder, root);
      const run = (cmd, ...args) =>
        execFileSync(cmd, args, { cwd: root, env, stdio: "pipe", timeout: 180000 });
      const moduleFile = path.join(root, "internal/modules/entry/module_gen.go");
      const generated = fs.readFileSync(moduleFile);
      run(cli, "generate");
      assert.deepEqual(fs.readFileSync(moduleFile), generated);
      run("go", "build", "-mod=readonly", "-o", path.join(dir, "service"), ".");
    };
    generate("saved");
    await serve(dir, env, async (request) => {
      await request("POST", "entries", { quantity: 0 }, 422);
      await request("POST", "entries", { quantity: 1 }, 201);
    });
    rule.condition.any[0].all[0].value = "1";
    assert.throws(() => generate("overlapping"), /overlap|ambiguous|decision|workflow/i);
    assert.ok(!fs.existsSync(path.join(dir, "overlapping/out.zip")));
    rule.condition.any[1].all[0].value = "2";
    policy.version++;
    generate("updated");
    await serve(dir, env, async (request) => {
      await request("POST", "entries", { quantity: 1 }, 422);
      await request("POST", "entries", { quantity: 2 }, 201);
      assert.deepEqual((await request("GET", "entries", null, 200)).map((r) => r.quantity).sort(), [1, 2]);
    });
  },
);
