const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { randomBytes } = require("node:crypto");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const fixture = require("../domain-fixture.cjs");
const available = ["better-sqlite3", "jsonwebtoken", "knex", "mongoose", "helmet", "swagger-jsdoc"].every(
  (name) => {
    try {
      require.resolve(name);
      return true;
    } catch {
      return false;
    }
  },
);
async function freePort() {
  const s = net.createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const port = s.address().port;
  await new Promise((done) => s.close(done));
  return port;
}
for (const runtime of ["go", "node"]) {
  const go = runtime === "go";
  test(
    runtime + " generated API enforces domain behavior before and after GUI regeneration",
    {
      skip:
        (!available || (go && !process.env.KIMEPOP_GUI_TEST_GO)) &&
        "Set NODE_PATH with generated dependencies and KIMEPOP_GUI_TEST_GO",
    },
    async (t) => {
      const { commands, plan } = await import("../../gui/web/design.mjs");
      const { signAccessToken } = require("../../templates/core/iam/tokens");
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "kp-live-domain-"));
      t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
      const d = await fixture(runtime),
        root = path.join(cwd, d.name);
      d.modules[0].behavior.customActions.invoiceLookup = {
        builtin: "records",
        target: "query",
        method: "GET",
        path: "by-code",
        permission: "invoice:lookup",
        from: [],
        to: [],
        projection: { filters: { refCode: "code" }, columns: { units: "quantity", label: "code" }, limit: 1 },
      };
      d.modules[0].behavior.actions.push("archive");
      const { field } = await import("../../gui/web/design.mjs");
      for (const [key, type, value] of [
        ["allowance", "money", { amount: "38.42", currency: "TZS" }],
        ["weight", "quantity", { value: "1.05", unit: "kg" }],
        ["rate", "percentage", "50.00"],
        ["region", "country", "TZ"],
        ["deadline", "dateOnly", "2024-02-29"],
        ["cutoff", "timeOnly", "21:30:00"],
        ["billingCurrency", "currency", "TZS"],
        ["serialNumber", "bigInteger", "9007199254740993"],
      ]) {
        const exact = ["percentage", "money", "quantity"].includes(type);
        d.modules[0].fields.push({
          ...field(key, type, true),
          arg: exact ? "12,2" : "",
          options: { default: value, ...(exact ? { minExact: "1.00", maxExact: "99.99" } : {}) },
        });
      }
      const env = {
        ...process.env,
        AUTH_MODE: "jwt",
        APP_ENV: "development",
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        JWT_SECRET: randomBytes(36).toString("hex"),
        DATABASE_URL: path.join(cwd, "fixture.db"),
        TEST_EVENTS: path.join(cwd, "events.log"),
        PORT: String(await freePort()),
      };
      const cli = go
        ? [process.env.KIMEPOP_GUI_TEST_GO]
        : [process.execPath, require.resolve("../../bin/cli")];
      const run = (dir, command, ...args) =>
        execFileSync(command, args, { cwd: dir, env, stdio: "pipe", encoding: "utf8", timeout: 120000 });
      for (const [i, args] of commands(plan(d)).entries()) run(i ? root : cwd, ...cli, ...args);
      if (!go) run(root, process.execPath, "src/db.js", "migrate");
      run(root, ...cli, "migrate", "create", "baseline");
      if (!go) {
        // Earlier generators kept the full field hash as the base for
        // dynamic defaults. Simulate an old declaration before first apply.
        const file = path.join(root, "migrations/kimepop/000001-baseline.json");
        const revision = JSON.parse(fs.readFileSync(file, "utf8"));
        const issuedAt = revision.fields["invoice.issuedAt"];
        issuedAt.base = issuedAt.hash;
        fs.writeFileSync(file, JSON.stringify(revision, null, 2) + "\n");
      }
      run(root, ...cli, "migrate", "apply");
      const policy = path.join(
        root,
        go ? "internal/domain/invoice/rules.go" : "src/modules/invoice/policies/invoice.policy.js",
      );
      const authored = fs
        .readFileSync(policy, "utf8")
        .replace(
          go ? "return permitByDefault" : "return true; // kimepop:policy-stub",
          go
            ? 'return permitByDefault && (record == nil || actor["userId"] != "denied")'
            : 'return actor?.userId !== "denied"; // scope',
        );
      assert.match(authored, /denied/);
      fs.writeFileSync(policy, authored);
      const base = "http://127.0.0.1:" + env.PORT;
      async function request(method, url, permission, status, data, userId = "operator") {
        const headers = { "Content-Type": "application/json" };
        if (permission)
          headers.authorization =
            "Bearer " +
            signAccessToken({ userId, permissions: [permission].flat() }, { secret: env.JWT_SECRET });
        const result = await fetch(base + "/api/v1/" + url, {
          method,
          headers,
          body: data ? JSON.stringify(data) : undefined,
        });
        const body = await result.json().catch(() => ({}));
        assert.ok(
          [status].flat().includes(result.status),
          method + " " + url + " expected " + status + " got " + result.status + " " + body.error?.code,
        );
        if (result.status === 500) assert.doesNotMatch(JSON.stringify(body), /private-example/);
        return body.data;
      }
      const workspace = require("../../gui/project")(root, cli);
      const binary = path.join(cwd, "api");
      async function service(callback) {
        if (go) run(root, "go", "build", "-o", binary, ".");
        const child = spawn(
          go ? binary : process.execPath,
          go
            ? []
            : [
                "-e",
                `(async()=>{await require("./src/db").connectDatabase();require("./src/core/events").eventsHandler.subscribe("INVOICE_REVIEW_REQUESTED",event=>require("node:fs").appendFileSync(process.env.TEST_EVENTS,event.reason+"\\n"));require("./src/core/events").eventsHandler.subscribe("INVOICE_SUMMARY_CREATED",()=>require("node:fs").appendFileSync(process.env.TEST_EVENTS,"summary-created\\n"));require("./src/app").createApp().listen(Number(process.env.PORT),"127.0.0.1")})()`,
              ],
          { cwd: root, env, stdio: "ignore" },
        );
        try {
          const deadline = Date.now() + 60000;
          while (Date.now() < deadline) {
            if (child.exitCode !== null || child.signalCode !== null) throw Error("Generated service exited");
            let ready = false;
            try {
              const health = await fetch(base + "/health", { signal: AbortSignal.timeout(2500) });
              await health.body?.cancel();
              ready = health.ok;
            } catch {
              // Initial connection attempts may precede the listener.
            }
            if (ready) return await callback();
            await delay(100);
          }
          throw Error("Generated service failed to become healthy in 60 seconds");
        } finally {
          if (child.exitCode === null) {
            const closed = once(child, "exit");
            child.kill();
            await closed;
          }
        }
      }
      let id;
      await service(async () => {
        await request("GET", "bills/stages", "invoice:read", 403);
        const nextRoute = "bills/next-stages",
          grant = "invoice:transitions";
        await request("GET", nextRoute + "?stage=draft", null, 401);
        await request("GET", nextRoute + "?stage=draft", "invoice:stages", 403);
        for (const query of ["", "?stage=", "?stage=bad", "?stage=draft&stage=paid"])
          await request("GET", nextRoute + query, grant, 400);
        assert.deepEqual(await request("GET", nextRoute + "?stage=draft", grant, 200), {
          stage: "draft",
          destinations: ["ready"],
          terminal: false,
        });
        assert.deepEqual(await request("GET", nextRoute + "?stage=paid", grant, 200), {
          stage: "paid",
          destinations: [],
          terminal: true,
        });
        const stages = await request("GET", "bills/stages", "invoice:stages", 200);
        assert.deepEqual(stages, { statuses: ["draft", "ready", "paid"], initialStatus: "draft" });
        await request("POST", "bills/request-review", "invoice:create", 403, { reason: "no" });
        await request("POST", "bills/request-review", "invoice:requestReview", 400, {});
        await request("POST", "bills/request-review", "invoice:requestReview", 400, {
          reason: "a".repeat(221),
        });
        const accepted = await request("POST", "bills/request-review", "invoice:requestReview", 200, {
          reason: "Review close",
        });
        assert.deepEqual(accepted, { accepted: true });
        if (go) {
          const db = new (require("node:sqlite").DatabaseSync)(env.DATABASE_URL, { readOnly: true });
          try {
            const rows = db
              .prepare("SELECT event FROM kp_audit WHERE event LIKE '%INVOICE_REVIEW_REQUESTED%'")
              .all();
            assert.equal(rows.length, 1);
            assert.match(rows[0].event, /Review close/);
          } finally {
            db.close();
          }
        } else assert.equal(fs.readFileSync(env.TEST_EVENTS, "utf8"), "Review close\n");
        const value = { code: "invoice", quantity: 3, price: "4.12" };
        await request("POST", "bills", null, 401, value);
        await request("POST", "bills", "invoice:read", 403, value);
        await request("POST", "bills", "invoice:create", 400, { ...value, total: "0.00" });
        const created = await request(
          "POST",
          "bills",
          "invoice:create",
          201,
          value,
        );
        id = created.invoiceId;
        assert.match(
          created.reference,
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        );
        assert.ok(Math.abs(Date.parse(created.issuedAt) - Date.now()) < 60000);
        assert.equal(created.issuedOn, created.issuedAt.slice(0, 10));
        assert.equal(created.total, "12.36");
        assert.deepEqual(created.allowance, { amount: "38.42", currency: "TZS" });
        assert.deepEqual(created.weight, { value: "1.05", unit: "kg" });
        assert.equal(created.region, "TZ");
        assert.equal(created.deadline, "2024-02-29");
        assert.equal(created.cutoff, "21:30:00");
        assert.equal(created.serialNumber, "9007199254740993");
        assert.equal(created.rate, "50.00");
        assert.equal(created.billingCurrency, "TZS");
        for (const rate of ["0.99", "100.00", 2.5]) {
          await request("PATCH", "bills/" + id, "billing:edit", 400, { rate });
        }
        assert.equal(created.status, "draft");
        await request("POST", "bills", "invoice:create", 409, value);
        const grants = ["invoice:read", "invoice:lookup"];
        const lookup = "bills/by-code?refCode=invoice";
        for (const permission of grants) await request("GET", lookup, permission, 403);
        for (const query of ["", "?refCode=", "?refCode=invoice&refCode=other", "?refCode=invoice&all=1"])
          await request("GET", "bills/by-code" + query, grants, 400);
        assert.deepEqual(await request("GET", "bills/by-code?refCode=missing", grants, 200), {
          items: [],
          truncated: false,
        });
        assert.deepEqual(await request("GET", lookup, grants, 200), {
          items: [{ units: 3, label: "invoice" }],
          truncated: false,
        });
        const extra = await request("POST", "bills", "invoice:create", 201, {
          ...value,
          quantity: 7,
        });
        const resultPage = await request("GET", lookup, grants, 200);
        assert.equal(resultPage.items.length, 1);
        assert.equal(resultPage.truncated, true);
        assert.deepEqual(await request("GET", lookup, grants, 200, undefined, "denied"), {
          items: [],
          truncated: false,
        });
        await request("PATCH", "bills/" + extra.invoiceId + "/archive", "invoice:archive", 200, {
          reason: "close",
        });
        assert.deepEqual(await request("GET", lookup, grants, 200), {
          items: [{ units: 3, label: "invoice" }],
          truncated: false,
        });
        const url = "bills/" + id;
        await request("PATCH", url + "/escalate", "invoice:prioritize", 403, {});
        assert.equal(
          (await request("PATCH", url + "/escalate", "invoice:escalate", 200, {})).priority,
          "high",
        );
        for (const level of ["invalid", 1, ["normal"], undefined]) {
          await request("POST", url + "/reprioritize", "invoice:prioritize", 400, { level });
        }
        assert.equal((await request("GET", url, "invoice:read", 200)).priority, "high");
        assert.equal(
          (await request("POST", url + "/reprioritize", "invoice:prioritize", 200, { level: "low" }))
            .priority,
          "low",
        );
        await request("PATCH", url, "invoice:update", 403, { quantity: 4 });
        const updated = await request("PATCH", url, "billing:edit", 200, { quantity: 4 });
        assert.equal(updated.total, "16.48");
        assert.equal(updated.issuedAt, created.issuedAt);
        assert.equal(updated.reference, created.reference);
        await request("PATCH", url + "/status", "invoice:changeStatus", [400, 422], { status: "ready" });
        await request("PATCH", url + "/status", "invoice:changeStatus", [400, 422], { status: "paid" });
        await request("PATCH", url + "/finalize", "invoice:read", 403, {});
        await request("PATCH", url + "/finalize", "invoice:finalize", 400, {});
        await request("PATCH", url + "/finalize", "invoice:finalize", 400, { note: ["wrong"] });
        const result = await request("PATCH", url + "/finalize", "invoice:finalize", 200, {
          note: "Verified",
        });
        assert.equal(result.memo, "Verified");
        assert.equal(result.checked, true);
        assert.ok(Math.abs(Date.parse(result.checkedAt) - Date.now()) < 60000);
        assert.equal(result.status, "ready");
        await request("PATCH", url + "/finalize", "invoice:finalize", 422, { note: "Repeated" });
        if (go) {
          await request("GET", url + "/audit", "invoice:read", 403);
          await request("GET", url + "/audit", "invoice:audit", 403);
          const history = await request("GET", url + "/audit", ["invoice:read", "invoice:audit"], 200);
          assert.ok(history.length);
        }
        await request("DELETE", url, "invoice:delete", [404, 405]);
      });
      const before = workspace.read(),
        b = before.design.modules[0].behavior;
      const allowance = before.design.modules[0].fields.find((f) => f.name === "allowance");
      assert.deepEqual(allowance.options, {
        default: { amount: "38.42", currency: "TZS" },
        minExact: "1.00",
        maxExact: "99.99",
      });
      allowance.options.default.amount = "39.55";
      b.customActions.invoiceLookup.projection = {
        filters: { urgency: "priority", reviewed: "checked" },
        columns: { amount: "quantity" },
        limit: 5,
      };
      b.customActions.stageOptions.path = "current-stages";
      b.customActions.requestReview.permission = "review:submit";
      b.customActions.nextStages.permission = "billing:transitions";
      b.customActions.escalate.set.priority = { literal: "normal" };
      b.transitions.ready = ["draft"];
      b.initialStatus = "paid";
      b.basePath = "invoices-v2";
      b.actions = b.actions.filter((name) => name !== "update");
      b.permissions.read = "billing:read";
      b.customActions.amend.permission = "billing:amend";
      b.customActions.amend.set.checked = false;
      const preview = await workspace.review(before.revision, before.design);
      assert.ok(preview.files.length);
      workspace.apply(preview.id);
      run(root, ...cli, "migrate", "create", "allowance");
      run(root, ...cli, "migrate", "check");
      run(root, ...cli, "migrate", "apply");
      run(root, ...cli, "migrate", "verify");
      assert.equal(fs.readFileSync(policy, "utf8"), authored);
      await service(async () => {
        await request("GET", "invoices-v2/stages", "invoice:stages", [403, 404]);
        const options = await request("GET", "invoices-v2/current-stages", "invoice:stages", 200);
        assert.equal(options.initialStatus, "paid");
        const path = "invoices-v2/next-stages?stage=ready";
        await request("GET", path, "invoice:transitions", 403);
        assert.deepEqual(await request("GET", path, "billing:transitions", 200), {
          stage: "ready",
          destinations: ["draft"],
          terminal: false,
        });
        await request("POST", "invoices-v2/request-review", "invoice:requestReview", 403, {
          reason: "stale",
        });
        await request("POST", "invoices-v2/request-review", "review:submit", 200, {
          reason: "Annual review",
        });
        const route = "invoices-v2/" + id;
        await request("GET", "bills/" + id, "billing:read", 404);
        await request("GET", route, "invoice:read", 403);
        const saved = await request("GET", route, "billing:read", 200);
        assert.equal(saved.total, "16.48");
        assert.equal(saved.status, "ready");
        assert.equal(saved.memo, "Verified");
        assert.equal(saved.priority, "low");
        assert.equal(
          (await request("PATCH", route + "/escalate", "invoice:escalate", 200, {})).priority,
          "normal",
        );
        await request("POST", route + "/amend", "invoice:amend", 403, { units: 8 });
        await request("POST", route + "/amend", "billing:amend", 400, { units: "bad" });
        const amended = await request("POST", route + "/amend", "billing:amend", 200, { units: 8 });
        assert.equal(amended.checked, false);
        assert.equal(amended.status, "ready");
        assert.equal(amended.quantity, 8);
        assert.equal(amended.total, "32.96");
        const stored = await request("GET", route, "billing:read", 200);
        assert.equal(stored.quantity, 8);
        assert.equal(stored.allowance.amount, "38.42");
        assert.equal(stored.rate, "50.00");
        await request("POST", "invoices-v2", "invoice:create", 400, {
          code: "after", quantity: 1, price: "2.00", total: "0.00",
        });
        const fresh = await request("POST", "invoices-v2", "invoice:create", 201, {
          code: "after",
          quantity: 1,
          price: "2.00",
        });
        assert.equal(fresh.allowance.amount, "39.55");
        assert.equal(stored.checked, false);
        const lookup = "invoices-v2/by-code?urgency=normal&reviewed=false";
        await request("GET", lookup, ["invoice:read", "invoice:lookup"], 403);
        const grants = ["billing:read", "invoice:lookup"];
        for (const query of ["?urgency=bad&reviewed=false", "?urgency=normal&reviewed=0", "?refCode=invoice"])
          await request("GET", "invoices-v2/by-code" + query, grants, 400);
        assert.deepEqual(await request("GET", lookup, grants, 200), {
          items: [{ amount: 8 }],
          truncated: false,
        });
        await request("PATCH", route, "billing:edit", [404, 405], { quantity: 8 });
      });
      // Import an existing source-authored operation and apply only a response contract.
      const dir = path.join(root, go ? "internal/modules/invoice" : "src/modules/invoice");
      const specPath = path.join(dir, go ? "invoice.spec.json" : "invoice.spec.js");
      const spec = go ? JSON.parse(fs.readFileSync(specPath, "utf8")) : require(specPath);
      spec.customActions.createSummary = {
        target: "collection",
        permission: "invoice:summarize",
        method: "POST",
        path: "create-summary",
        event: "SUMMARY_CREATED",
        input: { selection: { type: "string", required: true } },
      };
      fs.writeFileSync(
        specPath,
        (go ? "" : "module.exports = ") + JSON.stringify(spec, null, 2) + (go ? "\n" : ";\n"),
      );
      run(root, ...cli, "generate");
      const hook = path.join(
        dir,
        go ? "action_createSummary.go" : "actions/createSummary/createSummary.hook.js",
      );
      const content = go
        ? fs.readFileSync(hook, "utf8").replace(
            `return core.Reject("This command requires an implementation.")`,
            `
        ctx.Data=core.Record{"count":float64(2)}
        switch ctx.Input["selection"]{
        case "extra": ctx.Data=core.Record{"count":float64(2),"extra":"private-example"}
        case "missing":ctx.Data=core.Record{}
        case "wrong":ctx.Data=core.Record{"count":"private-example"}
        }
        return nil`,
          )
        : `module.exports = () => async ({input})=>({data:{
          extra:{count:2,extra:"private-example"},missing:{},wrong:{count:"private-example"},valid:{count:2}
        }[input.selection]});`;
      fs.writeFileSync(hook, content);
      const contract = workspace.read();
      contract.design.modules[0].handlerResponses.createSummary.output = {
        count: { type: "integer", required: true },
      };
      workspace.apply((await workspace.review(contract.revision, contract.design)).id);
      assert.equal(fs.readFileSync(hook, "utf8"), content);
      await service(async () => {
        const route = "invoices-v2/create-summary";
        await request("POST", route, "billing:read", 403, { selection: "valid" });
        for (const selection of ["wrong", "extra", "missing"])
          await request("POST", route, "invoice:summarize", 500, { selection });
        assert.deepEqual(await request("POST", route, "invoice:summarize", 200, { selection: "valid" }), {
          count: 2,
        });
        if (go) {
          const db = new (require("node:sqlite").DatabaseSync)(env.DATABASE_URL, { readOnly: true });
          try {
            assert.equal(
              db
                .prepare("SELECT count(*) AS n FROM kp_audit WHERE event LIKE '%INVOICE_SUMMARY_CREATED%'")
                .get().n,
              1,
            );
          } finally {
            db.close();
          }
        } else assert.equal(fs.readFileSync(env.TEST_EVENTS, "utf8").split("summary-created").length - 1, 1);
      });
      const tightened = workspace.read();
      tightened.design.modules[0].fields.find((f) => f.name === "allowance").options.minExact = "39.00";
      const change = await workspace.review(tightened.revision, tightened.design);
      workspace.apply(change.id);
      run(root, ...cli, "migrate", "create", "minimum");
      for (const task of ["check", "apply"])
        assert.throws(() => run(root, ...cli, "migrate", task), /backfill/i);
      assert.match(run(root, ...cli, "migrate", "status"), /pending.*minimum/);
    },
  );
}
