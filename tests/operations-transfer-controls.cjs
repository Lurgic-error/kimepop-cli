// Exercise the pending and lost browser responses against one real TLS
// loopback object store. Only the response timing is controlled by the test.
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { controls, lab, go, button } = require("./fixtures/operation-controls.cjs");
const vault = require("./fixtures/operation-vault.cjs");
const { host } = require("./fixtures/source-history.cjs");

for (const runtime of ["node", "go"])
  test(
    runtime + " pending file restore is checked from both tabs and completes once",
    { skip: runtime === "go" && !go, timeout: 90000 },
    async (t) => {
      const ctx = await lab(t, { node: runtime === "node" });
      let release,
        pause = false,
        arrived;
      const waiting = new Promise((resolve) => {
        release = resolve;
      });
      const reading = new Promise((resolve) => {
        arrived = resolve;
      });
      const { requests, profile } = await vault(t, ctx.dir, ctx.stateDir, async (method) => {
        if (pause && method === "GET") {
          arrived();
          await waiting;
        }
      });
      const { binding } = (await ctx.status()).providers[0];
      await ctx.submit("storage", {
        binding,
        limit: 524288,
        types: ["text/plain"],
        provider: "primary",
        days: 1,
      });
      const bytes = Buffer.from("Bound to this private local object");
      await ctx.submit("upload", {
        profileBinding: binding,
        name: "receipt.txt",
        type: "text/plain",
        data: bytes.toString("base64"),
      });
      const item = (await ctx.status()).files[0];
      assert.equal(item.mirror.state, "Verified");
      const file = path.join(ctx.stateDir, "blobs", item.id);
      assert.ok(fs.readFileSync(file).equals(bytes));
      fs.rmSync(file);
      const { page, errors, dialog, open, press, requestFor, shot } = await controls(t, ctx);
      await open("files", "Restore local");
      // The issuing host only permits receipt lookup while the writer holds
      // its lock. Use a second real local GUI entry point to the same service
      // to observe its active transfer with a fresh, independently selected session.
      const peer = await host(ctx.root);
      t.after(() => peer.close());
      const observer = await page.context().browser().newPage({ reducedMotion: "reduce" });
      observer.setDefaultTimeout(10000);
      observer.on("pageerror", (error) => errors.push(error.name));
      await observer.goto(peer.origin + "/?view=files#project=" + peer.session);
      await button(observer, "Restore local").waitFor();
      const menu = page.locator(".ops-message");
      const status = async () => {
        const [response] = await Promise.all([
          page.waitForResponse((r) => requestFor(r.request(), "lookup")),
          press("Check status", menu),
        ]);
        assert.equal(response.status(), 200);
        assert.equal(response.request().postDataJSON().id, packet.id);
        return (await response.json()).state;
      };
      let packet,
        active,
        recovered = 0;
      await page.route(ctx.origin + "/operations", async (route) => {
        if (!requestFor(route.request(), "recoverFile")) return route.continue();
        packet = route.request().postDataJSON();
        recovered++;
        active = route.fetch();
        await Promise.race([reading, active]);
        await route.abort("failed");
      });
      await press("Restore local");
      assert.match(await dialog.innerText(), /receipt\.txt v1/);
      pause = true;
      try {
        await press("Restore version", dialog);
        await menu.getByText(/Outcome unknown/).waitFor();
        assert.equal(packet.file, item.id);
        assert.equal(packet.sha256, item.sha256);
        assert.equal(await status(), "pending");
        await menu.getByText(/host is processing/).waitFor();
        assert.equal(await status(), "pending");
        await menu.getByText(/host is processing/).waitFor();
        assert.equal(await button(menu, "Cancel unsent request").count(), 0);
        await observer.reload();
        const row = observer.locator(".ops-version").filter({ hasText: item.name });
        await row.getByText(/Checking the private S3 copy/).waitFor();
        const [checked] = await Promise.all([
          observer.waitForResponse(
            (r) => r.url() === peer.origin + "/operations" && r.request().postDataJSON().action === "status",
          ),
          button(row, "Check status").press("Enter"),
        ]);
        assert.equal(checked.status(), 200);
        const [current] = (await checked.json()).files;
        assert.equal(current.id, item.id);
        assert.equal(current.transferring, true);
        assert.equal(await button(row, "Restore local").count(), 0);
        assert.equal(fs.existsSync(file), false);
        await shot(runtime + "-pending-copy");
      } finally {
        release();
      }
      assert.equal((await active).status(), 200);
      assert.equal(await status(), "received");
      await menu.getByText(/host received/).waitFor();
      assert.ok(fs.readFileSync(file).equals(bytes));
      await page.reload();
      await button(page, "Restore local").waitFor();
      const final = await ctx.status();
      assert.deepEqual(
        final.files.map((f) => [f.id, f.version, f.sha256, f.transferring]),
        [[item.id, 1, item.sha256, false]],
      );
      assert.equal(recovered, 1);
      assert.deepEqual(
        requests.map((r) => r.method),
        ["PUT", "GET", "GET"],
      );
      assert.ok(requests.every((r) => r.signed));
      for (const tab of [page, observer]) {
        const html = await tab.content();
        for (const key of ["accessKeyId", "secretAccessKey", "endpoint", "bucket", "prefix"])
          assert.ok(!html.includes(profile[key]));
      }
      assert.deepEqual(errors, []);
    },
  );
