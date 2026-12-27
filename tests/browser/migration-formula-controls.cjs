const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { databaseControls, button } = require("../fixtures/database-controls.cjs");

for (const runtime of ["go", "node"])
  test(
    runtime + " formula correction retries only the read, refuses a stale approval and stores one repair",
    { timeout: 190000 },
    async (t) => {
      const go = runtime === "go";
      const row = {
        _id: "item-one",
        ticketId: "item-one",
        title: "synthetic operand",
        version: 1,
        units: 3,
        cost: "19.25",
        total: "22.25",
        metadata: { other: "preserve" },
      };
      function store(db, record) {
        const operation = go
          ? () =>
              db
                .prepare("INSERT OR REPLACE INTO kp_records(module,id,version,data) VALUES('ticket',?,?,?)")
                .run(record.ticketId, record.version, JSON.stringify(record))
          : () =>
              db
                .prepare(
                  "INSERT OR REPLACE INTO kp_documents(collection,record,payload) VALUES('ticket',?,?)",
                )
                .run(record.ticketId, JSON.stringify(record));
        try {
          operation();
        } finally {
          db.close();
        }
      }
      const { page, dialog, errors, open, press, waitFor, reply, app, state, sqlite, shot } =
        await databaseControls(t, runtime, {
          prepare({ run, root, sqlite }) {
            const env = {
              DATABASE_URL: path.join(root, "review.db"),
              DB_DRIVER: "sqlite",
              KIMEPOP_MIGRATION_ACTOR: "test",
            };
            const cli = (...args) => run(args, { env });
            cli(
              "m",
              "ticket",
              "-f",
              "title:string!,units:integer!,cost:decimal(10,2)!,total:decimal(14,2)",
              "--module-options",
              JSON.stringify({
                computed: { total: { op: "multiply", args: ["units", "cost"], version: 2 } },
              }),
            );
            cli("migrate", "create", "baseline");
            cli("migrate", "apply");
            store(sqlite(), { ...row, units: "invalid" });
          },
        });
      const data = () => {
        const db = sqlite();
        try {
          const active = JSON.parse(
            db
              .prepare(
                go
                  ? "SELECT data AS row FROM kp_records WHERE module='ticket'"
                  : "SELECT payload AS row FROM kp_documents WHERE collection='ticket'",
              )
              .get().row,
          );
          const events = db
            .prepare(
              go
                ? "SELECT count(*) AS n FROM kp_audit WHERE module='ticket'"
                : "SELECT count(*) AS n FROM kp_documents WHERE collection='auditLog'",
            )
            .get().n;
          return { active, events };
        } finally {
          db.close();
        }
      };
      const submissions = [];
      page.on("request", (req) => {
        if (req.method() === "POST" && req.url() === app.origin + "/fields/apply")
          submissions.push(req.postDataJSON().id);
      });
      const start = async () => {
        await press("Review fields", page.locator("main"));
        const target = dialog.getByRole("button", { name: /^Module · / });
        if ((await target.textContent()).includes("ticket")) return;
        await target.click();
        await page.getByRole("option", { name: "ticket", exact: true }).click();
        await button(dialog, "Recalculate formulas").waitFor();
      };
      const preview = (label) => reply("/fields/preview", () => press(label, dialog));
      const approve = async () => {
        await dialog.getByLabel("Operator ID", { exact: true }).fill("review-agent");
        await dialog.getByRole("checkbox", { name: "I have a backup and paused writes" }).check();
        return reply("/fields/apply", () => press("Apply recalculation", dialog));
      };
      const backup = async () => {
        const { revision } = await state();
        const plan = await app.request("/database", { action: "prepare", revision, operation: "backup" });
        const receipt = await app.request("/database", {
          action: "commit",
          id: plan.id,
          confirmed: true,
          revision,
        });
        assert.equal(receipt.status, "complete");
      };
      await open("migrations", "Refresh history");
      await start();
      await press("Cancel", dialog);
      await dialog.waitFor({ state: "hidden" });
      await open("formulas&module=ticket", "Review stored results");
      const direct = await reply("/fields/preview", () =>
        press("Review stored results", page.locator("main")),
      );
      assert.ok(direct?.issues?.length, "The formula shortcut must inspect the chosen module");
      assert.equal(await button(dialog, "Apply recalculation").count(), 0);
      assert.deepEqual(submissions, []);
      await press("Back", dialog);
      await press("Cancel", dialog);
      await dialog.waitFor({ state: "hidden" });
      await open("migrations", "Refresh history");
      await start();
      const blocked = await preview("Recalculate formulas");
      assert.ok(blocked.issues.length);
      assert.equal(await button(dialog, "Apply recalculation").count(), 0);
      await waitFor(/check formula inputs/, dialog);
      await press("Back", dialog);
      await preview("Recalculate formulas");
      assert.equal(data().events, 0);
      store(sqlite(), row);
      await backup();
      const reviewed = await preview("Check again");
      assert.ok(reviewed.id);
      await button(dialog, "Apply recalculation").waitFor();
      assert.doesNotMatch(await dialog.innerText(), /synthetic operand|19\.25/);
      assert.ok(await button(dialog, "Apply recalculation").isDisabled());
      await shot("formula-current-" + runtime);
      const changed = { ...row, units: 4, version: 2 };
      store(sqlite(), changed);
      const rejected = await approve();
      assert.equal(rejected.status, "rejected");
      assert.equal(rejected.id, reviewed.id);
      assert.equal(data().events, 0);
      assert.deepEqual(data().active, changed);
      await press("Review fields", dialog);
      await backup();
      const confirmed = await preview("Recalculate formulas");
      await waitFor(/77\.00/, dialog);
      const repaired = await approve();
      assert.equal(repaired.status, "complete");
      assert.equal(repaired.applied, 1);
      assert.deepEqual(submissions, [reviewed.id, confirmed.id]);
      assert.equal(data().events, 1);
      const { active } = data();
      assert.equal(active.total, "77.00");
      assert.equal(active.version, 3);
      assert.equal(active.units, 4);
      assert.equal(active.metadata.formulaVersions.total, 2);
      assert.equal(active.metadata.other, "preserve");
      assert.deepEqual(errors, []);
    },
  );
