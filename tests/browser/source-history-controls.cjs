const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { databaseControls, button } = require("../fixtures/database-controls.cjs");

for (const runtime of process.env.KIMEPOP_GO ? ["go", "node"] : ["node"])
  test(
    runtime +
      " saved history paginates, returns from a failed read and rechecks the same comparison without saving",
    async (t) => {
      const { page, open, dialog, press, root, app, errors, reply } = await databaseControls(t, runtime);
      const initial = (await app.request("/project")).revision;
      const publication = require("../../gui/source-history")(root);
      const entries = new Set();
      for (let i = 0; i < 13; i++) {
        const id = randomUUID();
        entries.add(id);
        publication.begin(id, "generate", [
          { rel: "ignored-file", next: { mode: 0o600, data: Buffer.from("private-content") } },
        ])("rejected");
      }
      const id = randomUUID();
      entries.add(id);
      const finish = publication.begin(id, "generate", [
        { rel: "latest-file", next: { mode: 0o600, data: Buffer.from("private-content") } },
      ]);
      const history = "/source/history";
      const writes = [];
      const calls = [];
      page.on("request", (r) => {
        if (r.method() !== "POST") return;
        const p = new URL(r.url()).pathname;
        if (["/apply", "/review", "/generate", "/apply/cancel", "/source/recovery"].includes(p))
          writes.push(p);
        if (p === history) calls.push(r.postDataJSON());
      });
      await open("overview", "Project tools");
      await press("Project tools");
      const first = await reply(history, () => press("Source history", dialog));
      assert.equal(first.items.length, 12);
      assert.equal(first.before, first.items.at(-1).id);
      const rows = dialog.getByRole("button", { name: /^Inspect .*save/ });
      const more = await reply(history, () => press("Show older saves", dialog));
      assert.equal(more.items.length, 2);
      assert.deepEqual(new Set([...first.items, ...more.items].map((row) => row.id)), entries);
      await rows.nth(13).waitFor();
      assert.equal(await rows.count(), 14);
      assert.equal(await button(dialog, "Show older saves").count(), 0);
      const old = more.items[1].id;
      const locate = (key) => dialog.getByRole("button", { name: new RegExp(key + "$") });
      const source = locate(old);
      await page.route(app.origin + history, (route) => route.abort("failed"), { times: 1 });
      await source.press("Enter");
      await dialog.getByText("History unavailable", { exact: true }).waitFor();
      await press("Back to saves", dialog);
      assert.equal(await rows.count(), 14);
      assert.ok(await source.evaluate((el) => el === document.activeElement));
      await locate(id).click();
      await press("Compare files", dialog);
      await dialog.getByText(/Files 1–1 of 1/).waitFor();
      await dialog.getByText("Outcome unknown", { exact: true }).waitFor();
      finish("rejected");
      const checked = await reply(history, () => press("Check status", dialog));
      assert.equal(checked.item.id, id);
      assert.equal(checked.item.state, "rejected");
      await dialog.getByText("Rejected", { exact: true }).waitFor();
      assert.doesNotMatch(await dialog.innerText(), /private-content|latest-file|ignored-file/);
      await press("Back to save", dialog);
      await press("Back to saves", dialog);
      assert.ok(await locate(id).evaluate((el) => el === document.activeElement));
      assert.match(await locate(id).innerText(), /Rejected/);
      assert.deepEqual(calls, [
        {},
        { before: first.before },
        { id: old },
        { id },
        { id, page: 0 },
        { id, page: 0 },
      ]);
      assert.deepEqual(writes, []);
      assert.ok((await app.request("/project")).revision === initial);
      assert.deepEqual(errors, []);
    },
  );
