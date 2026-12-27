const assert = require("node:assert/strict");
const test = require("node:test");
const crypto = require("node:crypto");
const fs = require("node:fs");
const fixture = require("./fixture-account.cjs");

for (const runtime of ["go", "node"]) {
  test(
    runtime + " keeps consoles, accounts and database-scoped reports separate",
    { timeout: 180000 },
    async (t) => {
      process.env.KP_ACCOUNT_SQL = "sqlite";
      if (process.env.KP_TEST_GO_MFA_DRIVER) throw Error("Use only the isolated SQLite fixture.");
      await fixture(
        t,
        runtime === "node",
        async ({ config, email, password, page, post, errors }) => {
          const second = await page.context().browser().newPage();
          second.setDefaultTimeout(15000);
          await second.goto(new URL(page.url()).origin);
          for (const name of ["Open project", "Choose folder…"])
            await second.getByRole("button", { name, exact: true }).last().click();
          await second.getByRole("button", { name: "Review changes" }).waitFor();
          const other = (action, body) => post("admin", action, body, second);
          const initial = await other("describe");
          assert.ok(initial.host === config.host && initial.scope === config.scope);
          assert.equal(initial.authenticated, false);
          assert.ok(initial.archiveScope !== config.archiveScope);
          const account = config.account.ref;
          assert.equal((await other("sessions", { account })).error, 422);
          assert.equal((await other("call", { route: "GET /api/v1/users" })).status, 401);
          const member = { email: "reader@example.test", password: crypto.randomBytes(20).toString("hex") };
          const created = await post("admin", "call", {
            route: "POST /api/v1/users",
            body: { ...member, fullName: "Reader", roles: [], directPermissions: ["ticket:read"] },
          });
          assert.ok([200, 201].includes(created.status));
          const book = (view, operation, data = {}, target = page) =>
            post(
              "admin",
              "report",
              { archiveScope: view.archiveScope, module: "ticket", operation, ...data },
              target,
            );
          const version = (await book(config, "list")).version;
          assert.ok(version);
          const id = crypto.randomUUID();
          const saved = await book(config, "save", {
            id,
            version,
            definition: {
              name: "Only this reader",
              group: "month",
              scope: "active",
              status: "",
              from: "",
              to: "",
            },
          });
          assert.equal(saved.state, "saved");
          assert.equal((await other("login", member)).status, 200);
          const reader = await other("describe");
          assert.ok(reader.account.ref !== account);
          assert.equal((await other("sessions", { account })).error, 422);
          assert.equal((await other("call", { route: "GET /api/v1/users" })).status, 403);
          assert.equal((await other("call", { route: "GET /api/v1/tickets" })).status, 200);
          assert.equal((await book(config, "list", {}, second)).error, 422);
          assert.equal((await book(reader, "list", {}, second)).reports.length, 0);
          assert.equal((await book(reader, "status", { id }, second)).state, "unknown");
          assert.equal((await book(reader, "run", { reportId: saved.reportId }, second)).error, 422);
          assert.equal((await other("logout")).status, 200);
          assert.equal((await other("login", { email, password })).status, 200);
          const owner = await other("describe");
          assert.ok(owner.account.ref !== account);
          assert.equal((await book(owner, "list", {}, second)).reports.length, 1);
          assert.equal((await book(owner, "status", { id }, second)).state, "saved");
          assert.equal((await post("admin", "describe")).account.ref === account, true);
          await t.test("a stale tab cannot sign out a replacement account", async () => {
            // The original tab still shows owner controls after another tab replaced its session.
            assert.equal((await post("admin", "logout")).status, 200);
            assert.equal((await post("admin", "login", member)).status, 200);
            const replaced = await post("admin", "describe");
            const response = page.waitForResponse(
              (r) => r.url().endsWith("/admin") && r.request().postDataJSON().action === "logout",
            );
            await page.getByRole("button", { name: "Sign out", exact: true }).press("Enter");
            assert.equal((await response).status(), 422);
            await page.getByText(/The service session changed/).waitFor();
            assert.ok((await post("admin", "describe")).account?.ref === replaced.account.ref);
            assert.ok((await other("describe")).account.ref === owner.account.ref);
          });
          await t.test(
            "same account identifiers on a separate database cannot inherit report definitions or receipts",
            async () => {
              const original = process.env.DATABASE_URL;
              const clone = original + ".clone";
              const switchTo = async (database) => {
                await post("operations", "stop");
                if (database === clone) fs.copyFileSync(original, clone, fs.constants.COPYFILE_EXCL);
                process.env.DATABASE_URL = database;
                await post("operations", "start");
                for (let i = 0; i < 150; i++) {
                  if ((await post("operations", "status")).server.status === "Running") break;
                  await page.waitForTimeout(500);
                }
                assert.equal((await post("admin", "describe")).authenticated, false);
                assert.equal((await post("admin", "login", { email, password })).status, 200);
                return post("admin", "describe");
              };
              const moved = await switchTo(clone);
              assert.equal((await book(moved, "list")).reports.length, 0);
              assert.equal((await book(moved, "status", { id })).state, "unknown");
              const back = await switchTo(original);
              assert.equal((await book(back, "list")).reports.length, 1);
              assert.equal((await book(back, "status", { id })).state, "saved");
            },
          );
          assert.deepEqual(errors, []);
        },
        undefined,
        true,
      );
    },
  );
}
