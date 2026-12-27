// Native record file authorization through real managed APIs and Chromium.
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { randomBytes, createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const managedService = require("./fixtures/managed-service.cjs");
const jwt = require("jsonwebtoken");
const fingerprint = (bytes) => createHash("sha256").update(bytes);
function fixture(engine, database = {}, runtime = "go", inline = false) {
  const go = runtime === "go";
  const attachments = go || inline;
  const label = inline ? runtime + "-inline" : runtime;
  test(
    label + " " + engine + " native record file permissions, limits, archiving and verified download",
    // Starting and restarting each include a managed build and a listener check.
    { timeout: 240000 + 2 * 210000 },
    async (t) => {
      const old = { ...process.env };
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-native-files-")));
      t.after(() => {
        process.env = old;
        fs.rmSync(dir, { recursive: true, force: true });
      });
      const root = path.join(dir, "demo");
      const signing = randomBytes(32).toString("hex");
      for (const key of [
        "TENANT_ID",
        "JWT_AUDIENCE",
        "JWT_ISSUER",
        "KIMEPOP_IAM_ORIGIN",
        "KIMEPOP_ACCOUNT_POLICY",
      ])
        delete process.env[key];
      Object.assign(process.env, {
        KIMEPOP_GUI_HOME: path.join(dir, "state"),
        AUTH_MODE: "jwt",
        JWT_SECRET: signing,
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        DB_DRIVER: engine,
        DATABASE_URL: database.DATABASE_URL || path.join(dir, "fixture.db"),
        ...(engine === "mongodb" ? { MONGO_URI: database.MONGO_URI } : {}),
        ...(database.MYSQL_SERVER_PUBLIC_KEY_FILE
          ? { MYSQL_SERVER_PUBLIC_KEY_FILE: database.MYSQL_SERVER_PUBLIC_KEY_FILE }
          : {}),
        GOMAXPROCS: "1",
      });

      if (go) {
        const run = (cwd, ...args) => execFileSync(process.env.KIMEPOP_GO, args, { cwd, stdio: "pipe" });
        run(dir, "new", "demo", "--db", engine);
        run(
          root,
          "m",
          "product",
          "-f",
          "name:string!,source:file",
          "--files",
          "--module-options",
          '{"auditTrail":true}',
        );
        if (engine === "sqlite") run(root, "m", "voucher", "-f", "name:string!,source:file", "--files");
        const policy = path.join(root, "internal/modules/product/hooks.go");
        const authored = fs
          .readFileSync(policy, "utf8")
          .replace("return true", 'return actor["userId"] != "file-denied"');
        fs.writeFileSync(policy, authored);
        run(root, "upgrade", "--allow-dirty");
        assert.equal(fs.readFileSync(policy, "utf8"), authored);
        if (["sqlite", "postgres"].includes(engine)) run(root, "migrate", "create", "base");
        run(root, "migrate", "apply");
      } else {
        const run = (cwd, ...args) =>
          execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], { cwd, stdio: "pipe" });
        run(dir, "new", "demo", "--db", engine);
        if (inline) {
          run(root, "m", "product", "-f", "name:string!", "--files");
          if (engine === "sqlite") run(root, "m", "voucher", "-f", "name:string!", "--files");
        } else {
          run(root, "m", "product", "-f", "name:string!,source:file,receipt:document,photo:image");
          if (engine === "sqlite") run(root, "m", "voucher", "-f", "name:string!,source:file");
        }
        const policy = path.join(root, "src/modules/product/policies/product.policy.js");
        const authored = fs
          .readFileSync(policy, "utf8")
          .replace(
            "return true; // kimepop:policy-stub",
            "return actor?.userId !== 'file-denied'; // file policy",
          );
        fs.writeFileSync(policy, authored);
        run(root, "upgrade", "--allow-dirty");
        assert.equal(fs.readFileSync(policy, "utf8"), authored);
        if (engine !== "mongodb")
          execFileSync(process.execPath, ["src/db.js", "migrate"], { cwd: root, stdio: "pipe" });
      }
      const gui = await require("../gui/server")({ port: "0", chooseFolder: async () => root });
      const browser = await chromium.launch();
      t.after(async () => {
        await browser.close();
        gui.close();
      });
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
      page.setDefaultTimeout(12500);
      const base = "http://127.0.0.1:" + gui.address().port;
      const capture = async (name) => {
        if (process.env.KP_EVIDENCE)
          await page.screenshot({
            path: path.join(
              process.env.KP_EVIDENCE,
              "ops-files-" + label + "-" + engine + "-" + name + ".png",
            ),
          });
      };
      const btn = (name) => page.getByRole("button", { name, exact: true }).last();
      const click = (name) => btn(name).click();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.name));
      await page.goto(base + "/");
      await click("Open project");
      await click("Choose folder…");
      await btn("Review changes").waitFor();
      const link = base + "/?view=files" + new URL(page.url()).hash;
      const post = (endpoint, action, payload = {}) =>
        page.evaluate(
          async ({ endpoint, action, payload }) => {
            const headers = {
              "Content-Type": "application/json",
              "X-Kimepop-Session": new URLSearchParams(location.hash.slice(1)).get("project"),
            };
            const send = (url, d) => fetch("/" + url, { method: "POST", headers, body: JSON.stringify(d) });
            const { revision } = await (await send("project", {})).json();
            const response = await send(endpoint, {
              revision,
              id: crypto.randomUUID(),
              confirmed: true,
              action,
              ...payload,
            });
            return response.ok ? response.json() : { error: response.status };
          },
          { endpoint, action, payload },
        );
      const origin = await managedService(post, "start");

      const issue = (grants, userId = "file-owner") =>
        jwt.sign(
          {
            userId,
            permissions: grants.map(
              (name) =>
                (!go && (name === "audit" || (!inline && ["listFiles", "downloadFile"].includes(name))) ? "console:" : "product:") +
                name,
            ),
          },
          signing,
          {
            expiresIn: "5m",
          },
        );
      const all = [
        "create",
        "update",
        "read",
        "archive",
        "restore",
        "uploadFile",
        "listFiles",
        "downloadFile",
        "deleteFile",
        "audit",
      ];
      const token = issue(all),
        basePath = origin + "/api/v1/products";
      async function call(method, path, status, body, access = token) {
        const json = body !== undefined && !(body instanceof FormData);
        const res = await fetch(basePath + path, {
          method,
          headers: {
            ...(access ? { authorization: "Bearer " + access } : {}),
            ...(json ? { "Content-Type": "application/json" } : {}),
          },
          body: json ? JSON.stringify(body) : body,
        });
        assert.equal(
          res.status,
          status,
          method +
            " " +
            path
              .split("/")
              .filter((x) => ["files", "archive", "restore", "audit"].includes(x))
              .join("/") +
            " expected " +
            status +
            " got " +
            res.status,
        );
        if (status >= 400) {
          await res.arrayBuffer();
          return;
        }
        if (res.headers.has("Content-Disposition")) {
          assert.match(res.headers.get("Content-Disposition"), /^attachment;/);
          assert.equal(res.headers.get("Cache-Control"), "no-store");
          return Buffer.from(await res.arrayBuffer());
        }
        return (await res.json()).data;
      }
      const create = async (name) => (await call("POST", "", 201, { name })).productId;
      const recordId = await create("first"),
        other = await create("second");
      const target = "/" + recordId,
        files = target + "/files";
      const upload = (name, bytes, expected, access = token) => {
        const form = new FormData();
        form.set("file", new Blob([bytes], { type: "text/plain" }), name);
        return call("POST", files, expected, form, access);
      };
      const sample = Buffer.from("restricted synthetic contents");
      if (attachments) {
        await upload("guard.txt", sample, 401, null);
        await upload("guard.txt", sample, 403, issue(["read"]));
        await upload("guard.txt", sample, 403, issue(["uploadFile"]));
        await upload("guard.txt", sample, 403, issue(all, "file-denied"));
        await upload("wrong.pdf", sample, 400);
        await upload("large.txt", Buffer.alloc((8 << 20) + 1, 97), 413);
        assert.deepEqual(await call("GET", files, 200), []);
        const data = Buffer.alloc(8 << 20, 97);
        const exact = await upload("exact.txt", data, 201);
        const remote = files + "/" + exact.fileId;
        assert.equal(exact.sha256, fingerprint(data).digest("hex"));
        assert.ok((await call("GET", remote, 200)).equals(data));
        await call("GET", "/" + other + "/files/" + exact.fileId, 404);
        await call("GET", remote, 403, undefined, issue(all, "file-denied"));
        await call("GET", remote, 403, undefined, issue(["read", "listFiles"]));
        await call("GET", remote, 403, undefined, issue(["downloadFile"]));
        await call("GET", files, 403, undefined, issue(["read"]));
        if (go) {
          await call("PATCH", "/" + other, 422, { source: exact.fileId });
          await call("PATCH", target, 200, { source: exact.fileId });
          await call("DELETE", remote, 422, { reason: "in use" });
          await call("PATCH", target, 200, { source: null });
        }
        await call("DELETE", remote, 400, {});
        await call("DELETE", remote, 200, { reason: "fixture" });
        await call("GET", remote, 404);
      }
      const admin = (action, payload = {}) => post("admin", action, payload);
      const login = async (access) => {
        assert.equal((await admin("bearer", { token: access })).status, 200);
        return (await admin("describe")).archiveScope;
      };
      const scope = await login(token);
      await page.goto(link);
      const inspectPicker = async (label, alternate) => {
        const before = btn(label);
        await before.press("Enter");
        await page.keyboard.press("End");
        await page.keyboard.press("Escape");
        assert.ok(await before.evaluate((e) => document.activeElement === e));
        await before.press("ArrowDown");
        await page.keyboard.press("End");
        await page.keyboard.press("Enter");
        await btn(alternate).click();
        await page.getByRole("option", { name: label.slice(label.indexOf(" · ") + 3), exact: true }).click();
        await before.waitFor();
        assert.equal(await page.getByLabel("Record ID", { exact: true }).inputValue(), recordId);
      };
      await click("Upload file");
      await page
        .locator("dialog input[type=file]")
        .setInputFiles({ name: "summary.txt", mimeType: "text/plain", buffer: sample });
      await click("Store file");
      if (attachments) {
        let uploads = 0;
        if (inline) {
          await btn("Details").waitFor();
          const stored = (await post("operations", "status")).files[0];
          const selection = { module: "product", recordId, fileId: stored.id, sha256: stored.sha256 };
          assert.equal((await admin("upload", selection)).error, 422);
          assert.equal((await admin("upload", { ...selection, archiveScope: scope, sha256: "a".repeat(64) })).error, 422);
          assert.deepEqual(await call("GET", files, 200), []);
        }
        await click("Attach to record");
        await page.getByLabel("Record ID", { exact: true }).fill(recordId);
        if (engine === "sqlite") await inspectPicker("Module · product", "Module · voucher");
        if (inline) {
          await page.route("**/admin", async (route) => {
            const payload = route.request().postDataJSON();
            if (payload.action !== "upload") return route.continue();
            uploads++;
            assert.equal(payload.sha256, fingerprint(sample).digest("hex"));
            await route.fetch();
            await route.abort();
          });
        }
        await click("Attach file");
        if (inline) {
          await btn("Check status").waitFor();
          await page.reload();
          assert.equal(uploads, 1);
          await page.unroute("**/admin");
        }
        await page.getByText("Attachment saved.", { exact: true }).waitFor();
      } else {
        await click("Grant access");
        await page.getByLabel("Record ID", { exact: true }).fill(recordId);
        if (engine === "sqlite") await inspectPicker("Module · product", "Module · voucher");
        await page.getByLabel("User ID", { exact: true }).fill("file-owner");
        await click("Grant access");
        await click("Save reference");
        await page.getByLabel("Record ID", { exact: true }).fill(recordId);
        if (engine === "sqlite") {
          const label = "Record field · product · source (file)";
          await inspectPicker(label, "Record field · voucher · source (file)");
          await click("Review reference");
          await click("Edit target");
          await btn(label).waitFor();
          assert.equal(await page.getByLabel("Record ID", { exact: true }).inputValue(), recordId);
          assert.equal((await call("GET", target, 200)).source, undefined);
        }
        await click("Review reference");
        const confirm = page
          .getByRole("dialog", { name: "Review reference" })
          .getByRole("button", { name: "Save reference" });
        await confirm.waitFor();
        await call("PATCH", target, 200, { name: "changed", version: 1 });
        await confirm.click();
        await page
          .getByText(/Record changed/)
          .last()
          .waitFor();
        assert.equal((await call("GET", target, 200)).source, undefined);
        await click("Cancel");
        await click("Save reference");
        await page.getByLabel("Record ID", { exact: true }).fill(recordId);
        await click("Review reference");
        await confirm.waitFor();
        await capture("save");
        let submissions = 0;
        await page.route("**/admin", async (route) => {
          if (route.request().postDataJSON().action !== "reference-save") return route.continue();
          submissions++;
          await route.fetch();
          await route.abort();
        });
        await confirm.click();
        await btn("Check status").waitFor();
        await page.reload();
        await page.getByText("Reference saved.", { exact: true }).waitFor();
        assert.equal(submissions, 1);
        await page.unroute("**/admin");
        const linked = await call("GET", target, 200);
        assert.ok(linked.source);
        assert.equal(linked.version, 3);
        const meta = await admin("describe");
        assert.ok(meta.grants.includes("console:listFiles") && meta.grants.includes("console:downloadFile"));
        const review = {
          module: "product",
          recordId,
          field: "source",
          fileId: linked.source,
          archiveScope: scope,
        };
        assert.equal(
          (await admin("reference-review", { ...review, sha256: fingerprint(sample).digest("hex") })).error,
          422,
        );
        const fullReview = { ...review, field: "receipt", sha256: fingerprint(sample).digest("hex") };
        const version = (await admin("reference-review", fullReview)).version;
        assert.equal(version, 3);
        const receipt = await admin("reference-save", { ...fullReview, version });
        assert.equal(receipt.state, "complete");
        assert.deepEqual((await call("GET", target, 200)).receipt, {
          fileId: linked.source,
          sha256: fullReview.sha256,
        });
        assert.equal((await admin("reference-review", { ...fullReview, field: "photo" })).error, 422);
        assert.equal((await admin("reference-save", { ...fullReview, version, id: receipt.id })).error, 422);
        await call("GET", files, 401, undefined, null);
        await call("GET", files, 403, undefined, issue(["read"]));
        await call("GET", files, 403, undefined, issue(all, "file-denied"));
        await call("GET", files + "/" + linked.source, 403, undefined, issue(["listFiles", "downloadFile"]));
        await call("GET", files + "/" + linked.source, 403, undefined, issue(["read", "listFiles"]));
        await call("GET", files + "/" + linked.source, 404, undefined, issue(all, "someone-else"));
        await call("GET", "/" + other + "/files/" + linked.source, 404);
        await call("PATCH", "/" + other, 403, { source: linked.source, version: 1 });
      }
      const rows = await call("GET", files, 200);
      assert.equal(rows.length, 1);
      const saved = rows[0],
        savedPath = files + "/" + saved.fileId;
      assert.equal(saved.sha256, fingerprint(sample).digest("hex"));
      await call("PATCH", target + "/archive", 200, { reason: "fixture" });
      await call("GET", savedPath, 404);
      if (attachments) await upload("guard.txt", sample, 404);
      await call("PATCH", target + "/restore", 200, {});
      assert.ok((await call("GET", savedPath, 200)).equals(sample));
      const history = JSON.stringify(await call("GET", target + "/audit", 200));
      for (const e of attachments
        ? ["FILE_UPLOADED", "FILE_DOWNLOADED", "FILE_DELETED", "FILES_LISTED"]
        : ["FILE_DOWNLOADED", "FILES_LISTED", "PRODUCT_UPDATED"])
        assert.ok(history.includes(e), e);
      assert.doesNotMatch(history, /restricted synthetic contents|summary.txt/);
      const selection = { module: "product", recordId, archiveScope: scope };
      const list = await admin("record-files", selection);
      assert.equal(list.files?.length, 1);
      assert.equal(list.files[0].fileId, saved.fileId);
      const download = { ...selection, fileId: saved.fileId, sha256: saved.sha256 };
      assert.equal((await admin("record-download", { ...download, sha256: "a".repeat(64) })).error, 422);
      assert.equal((await admin("record-download", { ...download, recordId: other })).error, 422);
      await click("Browse attachments");
      await page.getByLabel("Record ID", { exact: true }).fill(recordId);
      if (engine === "sqlite") {
        await page.setViewportSize({ width: 320, height: 450 });
        await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        await inspectPicker("Module · product", "Module · voucher");
        await capture("picker");
        await page.evaluate(() => (document.documentElement.style.fontSize = ""));
        await page.setViewportSize({ width: 1440, height: 960 });
        await page.emulateMedia({ colorScheme: "light" });
      }
      await click("Find attachments");
      await btn("Download attachment").waitFor();
      await capture("drawer");
      const height = await page
        .locator(".ops-attachments .ops-actions button")
        .evaluateAll((items) => items.map((b) => b.getBoundingClientRect().height));
      assert.deepEqual(height, [42, 42]);
      const wait = page.waitForEvent("download");
      await click("Download attachment");
      const received = await wait;
      assert.equal(received.suggestedFilename(), "summary.txt");
      assert.ok(fs.readFileSync(await received.path()).equals(sample));
      for (const width of [768, 320]) {
        await page.setViewportSize({ width, height: 830 });
        await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        if (width === 320) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
        await btn("Download attachment").scrollIntoViewIfNeeded();
        assert.ok(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth &&
              [...document.querySelectorAll("dialog[open]")].every((d) => d.scrollWidth <= d.clientWidth + 1),
          ),
        );
        await capture(String(width));
      }
      const limited = await login(issue(["read", "listFiles"]));
      assert.equal((await admin("record-download", download)).error, 422);
      assert.equal((await admin("record-download", { ...download, archiveScope: limited })).error, 422);
      const requests = [];
      const observeFiles = (request) => {
        if (request.url() !== base + "/admin" || request.method() !== "POST") return;
        const { action, module, recordId, archiveScope } = request.postDataJSON();
        if (["describe", "record-files", "record-download"].includes(action))
          requests.push({ action, module, recordId, archiveScope });
      };
      let downloads = 0;
      page.on("request", observeFiles);
      page.on("download", () => downloads++);
      await click("Download attachment");
      const drawer = page.getByRole("dialog", { name: "Record attachments", exact: true });
      const recover = drawer.getByRole("button", { name: "Browse attachments", exact: true });
      await drawer.getByRole("status").filter({ hasText: /Reload attachments/ }).waitFor();
      assert.equal(await drawer.getByText("summary.txt", { exact: true }).count(), 0);
      assert.ok(await recover.evaluate((b) => document.activeElement === b));
      await page.keyboard.press("Enter");
      const lookup = page.getByRole("dialog", { name: "Browse attachments", exact: true });
      const record = lookup.getByLabel("Record ID", { exact: true });
      await lookup.waitFor();
      await drawer.waitFor({ state: "hidden" });
      assert.equal(await record.inputValue(), "");
      await lookup.getByRole("button", { name: "Module · product", exact: true }).waitFor();
      await record.fill(recordId);
      await lookup.getByRole("button", { name: "Find attachments", exact: true }).click();
      await drawer.getByText("summary.txt", { exact: true }).waitFor();
      await drawer.getByText(saved.fileId, { exact: true }).waitFor();
      await drawer.getByText(recordId, { exact: true }).waitFor();
      assert.deepEqual(requests.map((r) => r.action), ["record-download", "describe", "record-files"]);
      assert.ok(requests[0].archiveScope === scope && requests[2].archiveScope === limited && scope !== limited);
      assert.ok(requests[2].recordId === recordId && requests[2].module === "product");
      // The refreshed session may list this record, but still cannot download the bytes.
      await drawer.getByRole("button", { name: "Download attachment", exact: true }).click();
      await recover.waitFor();
      page.off("request", observeFiles);
      assert.equal(requests.length, 4);
      assert.ok(requests[3].action === "record-download" && requests[3].archiveScope === limited);
      assert.equal(await drawer.getByText("summary.txt", { exact: true }).count(), 0);
      assert.equal(downloads, 0);
      await login(token);
      if (attachments) {
        for (let i = 1; i < 19; i++) await upload("count.txt", sample, 201);
        const race = await Promise.all(
          [1, 2].map(async () => {
            const form = new FormData();
            form.set("file", new Blob([sample], inline ? { type: "text/plain" } : undefined), "count.txt");
            const r = await fetch(basePath + files, {
              method: "POST",
              headers: { authorization: "Bearer " + token },
              body: form,
            });
            await r.arrayBuffer();
            return r.status;
          }),
        );
        assert.equal(race.filter((n) => n === 201).length, 1);
        assert.ok(race.some((n) => [422, 409].includes(n)));
        assert.equal((await call("GET", files, 200)).length, 20);
        await upload("excess.txt", sample, 422);
      } else {
        await page.keyboard.press("Escape");
        await click("Revoke access");
        await click("Revoke access");
        await btn("Grant access").waitFor();
        await call("GET", savedPath, 404);
        assert.equal((await call("GET", target, 200)).source, saved.fileId);
        const renewed = await post("operations", "link", {
          file: saved.fileId,
          module: "product",
          recordId,
          actor: "file-owner",
          sha256: saved.sha256,
        });
        assert.ok(!renewed.error);
        assert.ok((await call("GET", savedPath, 200)).equals(sample));
        const restarted = await managedService(post, "restart");
        assert.notEqual(restarted, origin);
        const status = await post("operations", "status");
        assert.equal(status.server.origin, restarted);
        assert.equal(status.files[0].grant, false);
        const denied = await fetch(status.server.origin + "/api/v1/products" + savedPath, {
          headers: { authorization: "Bearer " + token },
        });
        assert.equal(denied.status, 404);
      }
      assert.deepEqual(errors, []);
      await post("operations", "stop");
    },
  );
}
module.exports = fixture;
if (require.main === module) {
  fixture("sqlite");
  fixture("sqlite", {}, "node");
  fixture("sqlite", {}, "node", true);
}
if (require.main === module)
  test("file fields generate managed Go modules on all trusted databases and protect older adapters", async (t) => {
    const { starter, plan, commands, field } = await import("../gui/web/design.mjs");
    for (const database of ["sqlite", "postgres", "mysql", "mongodb", "oracle", "sqlserver"]) {
      const design = { ...starter(), database };
      for (const type of ["file", "image", "document"])
        design.modules[0].fields.push(field(type + "Key", type));
      if (["oracle", "sqlserver"].includes(database)) {
        assert.throws(() => plan(design));
        continue;
      }
      assert.ok(commands(plan(design))[1].includes("--files"));
      if (!["mysql", "mongodb"].includes(database)) continue;
      design.modules[0].fields.push(field("masked", "encrypted"));
      assert.ok(commands(plan(design))[1].includes("--files"));
      assert.match(plan(design).modules[0].fields, /masked:encrypted/);
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-native-design-")));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const root = path.join(dir, "demo"),
        go = process.env.KIMEPOP_GO;
      execFileSync(go, ["new", "demo", "--db", database], { cwd: dir, stdio: "pipe" });
      execFileSync(go, ["m", "product", "-f", "name:string!"], { cwd: root, stdio: "pipe" });
      const project = require("../gui/project")(root, [go]);
      const src = path.join(root, "internal/documentdb/files.go");
      const save = fs.readFileSync(src);
      fs.unlinkSync(src);
      const review = async () => {
        const { revision, design } = project.read();
        design.modules[0].fields.push(field("imageKey", "image"));
        design.modules[0].fields.push(field("masked", "encrypted"));
        return project.review(revision, design);
      };
      await assert.rejects(review(), /Upgrade the framework/);
      fs.writeFileSync(src, save);
      for (const name of [
        "store/document_protection.go",
        "documentdb/adapters.go",
        database === "mysql" ? "documentdb/managed.go" : "documentdb/mongo_managed.go",
      ]) {
        const filename = path.join(root, "internal", name);
        const original = fs.readFileSync(filename);
        fs.writeFileSync(filename, "package legacy\n");
        const saved = project.read();
        await assert.rejects(review(), /Upgrade the framework.*encrypted fields/);
        assert.equal(project.read().revision, saved.revision);
        fs.writeFileSync(filename, original);
      }
      const result = project.apply((await review()).id);
      assert.ok(result.design.modules[0].fields.some((f) => f.type === "image"));
      assert.ok(result.design.modules[0].fields.some((f) => f.type === "encrypted"));
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(root, "internal/modules/product/product.spec.json"))).files,
        true,
      );
    }
  });
if (require.main === module)
  test("IAM catalogs only declare file permissions for opted-in managed modules or explicit consumers", (t) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-attachment-iam-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const cli = require.resolve("../bin/cli");
    const run = (cwd, ...args) => execFileSync(process.execPath, [cli, ...args], { cwd, stdio: "pipe" });
    const perms = ["console:listFiles", "console:downloadFile"];
    for (const mode of ["own", "consumer"]) {
      run(dir, "new", mode, "--db", "mongodb");
      const root = path.join(dir, mode);
      run(root, "add-iam");
      const registry = path.join(root, "src/modules/roles/_generated/permissions.registry.js");
      const manifest = () =>
        JSON.parse(
          fs
            .readFileSync(registry, "utf8")
            .match(/^const ALL_PERMISSIONS = Object\.freeze\((\[[^\n]+\])\);$/m)[1],
        );
      for (const p of perms) assert.ok(!manifest().includes(p));
      if (mode === "own") run(root, "m", "invoice", "-f", "title:string!,blob:file");
      else
        fs.writeFileSync(
          path.join(root, ".kimepop/consumer-permissions.json"),
          JSON.stringify(["invoice:read", ...perms]),
        );
      run(root, "generate");
      for (const p of perms) assert.ok(manifest().includes(p), p);
      run(root, "doctor");
    }
  });
