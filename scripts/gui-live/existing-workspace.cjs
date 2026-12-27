// Exercise existing workspace source review through the same loopback endpoints
// used by the browser. Create real services and sign in with synthetic users.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { randomBytes, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const setup = require("../../tests/workspace-fixture.cjs");
const managedService = require("../../tests/fixtures/managed-service.cjs");
const secret = () => randomBytes(48).toString("hex");
for (const platform of ["node", "go"])
  for (const embedded of [true, false]) {
    const other = platform === "go" ? "node" : "go";
    test(
      platform +
        " workspace adds " +
        (embedded ? "embedded IAM" : "standalone " + other + " IAM") +
        " and a new service",
      // Three independent builds plus migration, login and ownership review.
      { timeout: 3 * 210000 + 120000 },
      async (t) => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-existing-console-"));
        t.after(() => fs.rmSync(home, { recursive: true, force: true }));
        for (const name of [
          "DATABASE_URL",
          "MONGO_URI",
          "DB_DRIVER",
          "KIMEPOP_ACCOUNT_POLICY",
          "KIMEPOP_IAM_ORIGIN",
          "KIMEPOP_IAM_PREFIX",
          "KIMEPOP_TENANT_MODE",
          "PORT",
        ])
          delete process.env[name];
        process.env.KIMEPOP_GUI_HOME = home;
        const { read, review, apply, root, request } = await setup(t, platform);
        const manual = path.join(root, "services/catalog/authored.md");
        fs.writeFileSync(manual, "Keep this file");
        const setupIAM = await review(
          await read(),
          embedded
            ? { operation: "embedded", name: "catalog" }
            : { operation: "standalone", runtime: other, database: "sqlite", port: 3200 },
        );
        assert.ok(setupIAM.permissions.includes("supplier:read"));
        const saved = await apply(setupIAM);
        const issuerName = embedded ? "catalog" : "identity";
        assert.equal(saved.services.find((s) => s.identity).name, issuerName);
        const addition = await review(saved, {
          operation: "service",
          name: "billing",
          module: "invoice",
          runtime: embedded ? other : platform,
          port: 3201,
          database: "sqlite",
        });
        assert.ok(addition.permissions.includes("invoice:create"));
        const result = await apply(addition);
        assert.ok(result.services.some((s) => s.name === "billing"));
        assert.equal(fs.readFileSync(manual, "utf8"), "Keep this file");
        assert.deepEqual((await review(result, { operation: "sync" })).files, []);
        const shared = secret();
        const owner = { email: "admin@example.test", password: secret() };
        const staff = { email: "staff@example.test", password: secret() };
        const running = [];
        t.after(async () => {
          for (const issue of running.reverse()) await issue("operations", "stop").catch(() => {});
        });
        async function open(name) {
          const issuer = name === issuerName;
          const { session } = await request("/service", { revision: (await read()).revision, name });
          const post = (route, body = {}) => request("/" + route, body, 200, session);
          const { design } = await post("project");
          assert.equal(design.name, name);
          const state = await post("settings", { action: "read" });
          const config = await post("settings", {
            action: "update",
            confirmed: true,
            revision: state.revision,
            values: {
              AUTH_MODE: "jwt",
              JWT_SECRET: shared,
              JWT_REFRESH_SECRET: secret(),
              JWT_ISSUER: "urn:kp:iam",
              JWT_AUDIENCE: "urn:kp:catalog",
              TENANT_ID: "inventory",
              SERVICE_PURPOSE: "orders",
              LOG_LEVEL: "silent",
            },
            ...(issuer
              ? {
                  policy: {
                    sessionLimit: 8,
                    passwordHistory: 1,
                    passwordLength: 12,
                    idleMinutes: 20,
                    enableMfa: false,
                  },
                }
              : {}),
          });
          assert.ok(!JSON.stringify(config).includes(shared));
          const db = await post("database", { action: "read" });
          assert.equal(db.driver, "sqlite");
          const plan = await post("database", {
            action: "prepare",
            operation: "initialize",
            revision: db.revision,
          });
          const job = await post("database", {
            action: "commit",
            id: plan.id,
            revision: db.revision,
            confirmed: true,
          });
          assert.equal(job.status, "complete", design.runtime + " " + name + " database");
          const { revision } = await post("project");
          const issue = (route, action, fields = {}) =>
            post(route, { action, revision, confirmed: true, id: randomUUID(), ...fields });
          const act = (action, fields) => issue("admin", action, fields);
          const call = (route, body) => act("call", { route, body });
          if (issuer) assert.equal((await act("seed", owner)).status, 201);
          const startedAt = Date.now();
          running.push(issue);
          await managedService(issue, "start");
          const observed = (await read()).managed.find((item) => item.name === name);
          const actual = (await issue("operations", "status")).server;
          const checkedAt = observed.readiness?.at;
          assert.ok(Number.isSafeInteger(checkedAt) && checkedAt >= startedAt && checkedAt <= Date.now(),
            "readiness belongs to the current start");
          assert.deepEqual(observed, {
            name,
            readiness: { state: "passed", at: checkedAt },
            status: "Running",
            port: Number(new URL(actual.origin).port),
            changed: false,
          });
          if (!issuer) {
            const { issuers } = await act("describe");
            assert.equal(issuers.length, 1);
            assert.equal((await act("link", { issuer: issuers[0].id })).status, 200);
          }
          async function revisit() {
            const reopened = await request("/service", { revision: (await read()).revision, name });
            assert.ok(reopened.session === session, "return to the same service console");
            assert.equal((await issue("operations", "status")).server.status, "Running");
          }
          return { act, call, revisit };
        }
        const issuer = await open(issuerName);
        assert.equal((await issuer.act("login", owner)).status, 200);
        assert.equal(
          (
            await issuer.call("POST /api/v1/roles", {
              name: "billing",
              permissions: ["supplier:read", "invoice:create"],
            })
          ).status,
          201,
        );
        assert.equal(
          (
            await issuer.call("POST /api/v1/users", {
              ...staff,
              fullName: "Example operator",
              roles: ["billing"],
            })
          ).status,
          201,
        );
        const vendors = await open("vendors");
        const billing = await open("billing");
        await issuer.revisit();
        await vendors.revisit();
        assert.equal((await vendors.act("login", staff)).status, 200);
        assert.equal((await billing.act("login", staff)).status, 200);
        assert.equal((await vendors.call("GET /api/v1/suppliers")).status, 200);
        assert.equal((await vendors.call("POST /api/v1/suppliers", { name: "Denied" })).status, 403);
        assert.equal((await billing.call("GET /api/v1/invoices")).status, 403);
        assert.equal((await billing.call("POST /api/v1/invoices", { name: "Receipt" })).status, 201);
        assert.equal((await billing.act("logout")).status, 200);
        assert.equal((await billing.call("GET /api/v1/invoices")).status, 401);
        assert.equal((await billing.act("login", owner)).status, 200);
        const list = await billing.call("GET /api/v1/invoices");
        assert.equal(list.status, 200);
        assert.ok(JSON.stringify(list.body).includes("Receipt"));
        for (const issue of running.slice().reverse()) {
          await managedService(issue, "stop");
          running.pop();
        }
        for (let n = 0; n < 80 && (await read()).managed.some((s) => s.status !== "Stopped"); n++)
          await delay(100);
        assert.ok((await read()).managed.every((s) => s.status === "Stopped" && !s.port));
      },
    );
  }
