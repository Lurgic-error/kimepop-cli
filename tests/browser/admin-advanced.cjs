const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const { service } = require("../fixtures/workflow-service.cjs");
const setup = require("../fixtures/admin-app.cjs");
for (const runtime of ["go", "node"])
  test(runtime + " step review, versioned batch edits and record attachments", async (t) => {
    const { root, env, design, server, request } = await service(t, runtime, (m) => {
      setup(m);
      m.behavior.files = true;
    });
    const base = server.origin(),
      output = path.join(root, "advanced"),
      source = path.join(root, "design.json");
    fs.writeFileSync(source, JSON.stringify(design));
    await require("../../commands/adminApp").generateAdmin(source, output);
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1440, height: 840 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    let assets = output;
    await page.route(base + "/advanced/*", (route) => {
      const file = path.basename(new URL(route.request().url()).pathname);
      assert.ok(fs.readdirSync(assets).includes(file));
      return route.fulfill({ path: path.join(assets, file) });
    });
    const signIn = async (permissions = ["claim:*"]) => {
      const token = require("jsonwebtoken").sign({ userId: "maker", permissions }, env.JWT_SECRET, {
        expiresIn: "4m",
      });
      await page.locator("#access input").fill(token);
      await page.locator("#access button").click();
    };
    const btn = (name, region = page) => region.getByRole("button", { name, exact: true });
    const click = async (name, region) => btn(name, region).click();
    const pick = async (control, name) => {
      await control.click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    const shot = async (width, scale, state) => {
      await page.setViewportSize({ width, height: 725 });
      await page.evaluate((s) => (document.documentElement.style.fontSize = s + "%"), scale);
      assert.deepEqual(
        await page.evaluate(() =>
          [document.documentElement, ...document.querySelectorAll("dialog[open]")]
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => e.id || "root"),
        ),
        [],
      );
      assert.ok(
        await page.evaluate(() => {
          const ids = [...document.querySelectorAll("[id]")].map((n) => n.id);
          return ids.length === new Set(ids).size;
        }),
      );
      if (process.env.KP_EVIDENCE)
        await page.screenshot({
          path: path.join(
            process.env.KP_EVIDENCE,
            runtime + "-" + state + "-" + width + "-" + scale + ".png",
          ),
        });
    };
    await page.goto(base + "/advanced/index.html");
    await signIn();
    await click("Design form");
    await page.getByLabel("Kiswahili · title", { exact: true }).fill("Kichwa");
    const sample = page.locator("#preview").getByLabel("Title (required)");
    await sample.fill("Sample only");
    await click("Move verified up");
    assert.equal(await sample.inputValue(), "Sample only");
    const row = page.locator(".layout-row").filter({ hasText: "Label for evidence" });
    await pick(row.getByRole("button", { name: /^Component/ }), "Counted paragraph");
    await pick(row.getByRole("button", { name: /^Show input/ }), "verified is true");
    await row.getByLabel("Start new step").check();
    await shot(1440, 100, "steps");
    const layout = await page.getByLabel("Reusable layout for layout.json").inputValue();
    assert.doesNotMatch(layout, /Sample only/);
    assert.equal(JSON.parse(layout).claims[3].breakBefore, true);
    await click("Apply layout");
    await click("Add record");
    const editor = page.locator("#editor");
    const title = editor.getByLabel("Title (required)"),
      quantity = editor.getByLabel("Quantity (required)");
    await click("Continue", editor);
    await editor.getByRole("alert").waitFor();
    assert.ok(await title.evaluate((e) => e === document.activeElement));
    await title.fill("Step A");
    await quantity.fill("12");
    await pick(editor.locator(".picker > button"), "Yes");
    assert.equal(await editor.locator("#step").textContent(), "Step 1 of 2");
    await btn("Continue", editor).press("Enter");
    const evidence = editor.getByLabel("Evidence", { exact: true });
    await evidence.fill("Review this claim");
    await shot(785, 100, "step");
    await click("Back", editor);
    await pick(editor.locator(".picker > button"), "No");
    await click("Continue", editor);
    await editor.getByText("Review answers").waitFor();
    assert.doesNotMatch(await editor.locator("dl").innerText(), /Review this claim/);
    await click("Back", editor);
    await pick(editor.locator(".picker > button"), "Yes");
    await click("Continue", editor);
    assert.equal(await evidence.inputValue(), "Review this claim");
    await click("Continue", editor);
    await page.emulateMedia({ colorScheme: "dark" });
    await shot(320, 200, "review");
    assert.match(await editor.locator("dl").innerText(), /Review this claim/);
    await click("Save", editor);
    const first = page.locator("#results [data-record]").first();
    await first.waitFor();
    const [record] = (await request("maker", "GET")).data;
    assert.equal(record.evidence, "Review this claim");
    const id = record.claimId;
    const other = (await request("maker", "POST", "", { title: "Step B", quantity: 2 })).data.claimId;
    await click("Reload");
    await page.locator('[data-record="' + other + '"]').waitFor();
    await shot(1440, 100, "bulk");
    assert.ok(
      await page
        .locator("th.select-cell")
        .evaluate((e) => e.offsetHeight === e.parentNode.lastChild.offsetHeight && e.offsetHeight < 60),
    );
    await page.getByLabel("Select this page").check();
    await click("Add condition");
    await page.locator(".query-line input").fill("Step A");
    await click("Apply query");
    assert.equal(await page.locator("#results [data-record]").count(), 1);
    assert.match(await page.locator("#selected").innerText(), /Selection cleared/);
    assert.ok(await btn("Edit selected").isDisabled());
    await click("Clear query");
    await page.getByLabel("Select this page").check();
    await pick(page.getByRole("button", { name: /^Sort by/ }), "Quantity");
    await click("Apply query");
    assert.equal(await page.locator("#results input:checked").count(), 2);
    await pick(page.getByRole("button", { name: /^Direction/ }), "Descending");
    await click("Apply query");
    await click("Edit selected");
    const batch = page.locator("#batch");
    await pick(batch.getByRole("button", { name: /^Field/ }), "Quantity");
    await batch.getByLabel("Quantity (required)").fill("31");
    page.once("dialog", (d) => d.dismiss());
    await page.keyboard.press("Escape");
    assert.equal(await batch.getByLabel("Quantity (required)").inputValue(), "31");
    await click("Review changes", batch);
    await batch.getByText(id, { exact: true }).waitFor();
    await shot(785, 100, "preview");
    assert.equal((await request("maker", "PATCH", "/" + id, { version: 1, quantity: 15 })).code, 200);
    await click("Apply changes", batch);
    await batch.getByText("Changed since review").waitFor();
    await batch.getByText("Saved", { exact: true }).waitFor();
    await click("Close", batch);
    assert.equal((await request("maker", "GET", "/" + id)).data.quantity, 15);
    assert.equal((await request("maker", "GET", "/" + other)).data.quantity, 31);
    await click("Files " + id);
    const files = page.locator("#attachments");
    const chooser = files.locator("input[type=file]");
    const item = { name: "regional.txt", mimeType: "text/plain", buffer: Buffer.from("Durable example") };
    await chooser.setInputFiles({ ...item, name: "unsupported.zip" });
    assert.ok(await btn("Upload", files).isDisabled());
    await chooser.setInputFiles(item);
    await click("Remove", files);
    assert.equal(await chooser.evaluate((n) => n.files.length), 0);
    await chooser.setInputFiles(item);
    await page.setViewportSize({ width: 320, height: 725 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await btn("Upload", files).scrollIntoViewIfNeeded();
    await shot(320, 200, "files");
    const pathToFiles = base + "/api/v1/claims/" + id + "/files";
    await page.route(pathToFiles, (route) => route.fulfill({ status: 422, body: "{}" }), { times: 1 });
    await click("Upload", files);
    await files.getByText(/module’s rules/).waitFor();
    assert.equal(await chooser.evaluate((n) => n.files.length), 1);
    assert.equal((await request("maker", "GET", "/" + id + "/files")).data.length, 0);
    const submitted = page.waitForRequest((r) => r.url() === pathToFiles && r.method() === "POST");
    await click("Upload", files);
    await btn("Download regional.txt", files).waitFor();
    await page.setViewportSize({ width: 785, height: 725 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "100%"));
    await files.evaluate((e) => (e.scrollTop = 0));
    await shot(785, 100, "receipt");
    const dl = page.waitForEvent("download");
    await click("Download regional.txt", files);
    assert.deepEqual(fs.readFileSync(await (await dl).path()), item.buffer);
    await click("Close", files);
    assert.equal((await request("maker", "GET", "/" + id + "/files")).data.length, 1);
    assert.equal((await request("maker", "GET", "/" + id)).data.version, 3);
    assert.equal((await request("other", "GET", "/" + id + "/files")).code, 403);

    // The second record is at v2 after its successful batch update. Pause
    // the outgoing upload until a second client commits a real v3 PATCH.
    await click("Files " + other);
    await files.getByText("Version 2 · 0 files").waitFor();
    await chooser.setInputFiles(item);
    const racingURL = base + "/api/v1/claims/" + other + "/files";
    let peer;
    await page.route(
      racingURL,
      async (route) => {
        peer = await request("maker", "PATCH", "/" + other, { version: 2, quantity: 44 });
        await route.continue();
      },
      { times: 1 },
    );
    const response = page.waitForResponse((r) => r.url() === racingURL && r.request().method() === "POST");
    await click("Upload", files);
    const stale = await response;
    assert.equal(peer.code, 200);
    const after = (await request("maker", "GET", "/" + other)).data;
    const attachments = (await request("maker", "GET", "/" + other + "/files")).data;
    assert.deepEqual(
      {
        sent: await stale.request().headerValue("X-Kimepop-Parent-Version"),
        status: stale.status(),
        files: attachments.length,
        version: after.version,
        quantity: after.quantity,
      },
      { sent: "2", status: 409, files: 0, version: 3, quantity: 44 },
    );
    assert.equal(await (await submitted).headerValue("X-Kimepop-Parent-Version"), "2");
    await files.getByText(/The record changed/).waitFor();
    assert.equal(await chooser.evaluate((e) => e.files.length), 1);
    assert.ok(await btn("Upload", files).isDisabled());
    await shot(785, 100, "stale-file");
    await click("Remove", files);
    await click("Close", files);
    assert.equal(await page.locator("#pending").isVisible(), false);

    // A known change before submission is still caught without a POST.
    await click("Files " + other);
    await files.getByText("Version 3 · 0 files").waitFor();
    await chooser.setInputFiles(item);
    assert.equal((await request("maker", "PATCH", "/" + other, { version: 3, quantity: 45 })).code, 200);
    const attempts = [];
    const capture = (r) => {
      if (r.url() === racingURL && r.method() === "POST") attempts.push(r.method());
    };
    page.on("request", capture);
    await click("Upload", files);
    await files.getByText(/The record changed/).waitFor();
    page.off("request", capture);
    assert.deepEqual(attempts, []);
    await click("Remove", files);
    await click("Close", files);
    fs.writeFileSync(path.join(output, "layout.json"), layout);
    const profile = path.join(output, "regional.json");
    const regional = JSON.parse(fs.readFileSync(profile));
    regional.sw.titles = { claims: "Madai" };
    fs.writeFileSync(profile, JSON.stringify(regional));
    await page.reload();
    await pick(page.locator("#language .picker > button"), "Kiswahili");
    await signIn();
    await page.locator("#results th").filter({ hasText: "Kichwa" }).waitFor({ state: "attached" });
    assert.equal(await page.locator("#title").textContent(), "Madai");
    await btn("Faili za " + id).waitFor();
    const { execFileSync } = require("node:child_process");
    const customized = async (name, profile) => {
      const config = path.join(root, name + ".json");
      fs.writeFileSync(config, JSON.stringify({ version: 1, registers: [{ name: "claims", ...profile }] }));
      assets = path.join(root, name);
      execFileSync(
        process.execPath,
        [require.resolve("../../bin/cli"), "build-admin", source, assets, "--profile", config],
        { stdio: "pipe" },
      );
      await page.reload();
      await signIn();
      await page.locator("#results tbody tr").first().waitFor();
    };
    const operations = [];
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (path.startsWith("/api/")) operations.push({ method: r.method(), path });
    });
    await customized("inspector", {
      fields: ["title"],
      actions: ["list", "find", "listFiles", "downloadFile"],
    });
    for (const selector of ["#create", "#design", "#selection", "#query"])
      assert.equal(await page.locator(selector).isVisible(), false);
    for (const selector of ["#create", "#design", "#edit-selected"])
      await page.locator(selector).dispatchEvent("click");
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.doesNotMatch(
      await page.locator("body").textContent(),
      /Review this claim|Evidence|Quantity|Verified/,
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(1250, 100, "inspector");
    await btn("Open " + id).press("Enter");
    assert.equal(await title.isDisabled(), true);
    assert.equal(await editor.locator("#save").isVisible(), false);
    assert.equal(await editor.locator(".fields input").count(), 1);
    await editor.locator("form").evaluate((e) => e.requestSubmit());
    await page.keyboard.press("Escape");
    await click("Files " + id);
    await btn("Download regional.txt", files).waitFor();
    assert.equal(await files.locator("input").count(), 0);
    assert.match(await files.getByRole("status").innerText(), /1 file$/);
    await shot(785, 100, "download-only");
    await click("Close", files);
    assert.ok(operations.every((o) => o.method === "GET"));
    operations.length = 0;
    await customized("metadata", { fields: ["title"], actions: ["list", "find", "listFiles"] });
    await click("Files " + id);
    await files.getByText("regional.txt").waitFor();
    assert.equal(await files.locator("input").count(), 0);
    assert.equal(await files.locator("button").count(), 1);
    await click("Close", files);
    assert.ok(operations.every((o) => o.method === "GET" && !o.path.includes("/files/")));
    operations.length = 0;
    await customized("queue", { fields: ["title"], actions: ["list", "query", "design"] });
    assert.equal(await page.locator("#results button").count(), 0);
    await click("Add condition");
    assert.doesNotMatch(await page.locator("#query").textContent(), /Evidence|Verified|Quantity/);
    await click("Design form");
    assert.equal(await page.locator(".layout-row").count(), 1);
    assert.doesNotMatch(
      await page.getByLabel("Reusable layout for layout.json").inputValue(),
      /evidence|quantity|verified/,
    );
    await click("Cancel");
    assert.deepEqual(operations, [{ method: "GET", path: "/api/v1/claims" }]);
    operations.length = 0;
    await customized("adjust", {
      fields: ["title", "quantity"],
      actions: ["list", "find", "update", "batch"],
      updateFields: ["quantity"],
    });
    assert.equal(await page.locator("#create").isVisible(), false);
    await page.getByLabel("Select this page").check();
    await click("Edit selected");
    assert.equal(await batch.getByRole("option", { includeHidden: true }).count(), 1);
    await click("Close", batch);
    await click("Open " + id);
    assert.ok(await title.isDisabled());
    assert.ok(await quantity.isEditable());
    await quantity.fill("20");
    await page.setViewportSize({ width: 320, height: 725 });
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await quantity.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await shot(320, 200, "adjust");
    const sent = page.waitForRequest((r) => r.method() === "PATCH");
    await click("Save", editor);
    assert.deepEqual((await sent).postDataJSON(), { version: 3, quantity: 20 });
    await btn("Open " + id).waitFor();
    const changed = (await request("maker", "GET", "/" + id)).data;
    assert.equal(changed.quantity, 20);
    assert.equal(changed.evidence, "Review this claim");
    assert.equal(changed.title, "Step A");
    assert.deepEqual(
      operations.filter((r) => r.method !== "GET"),
      [{ method: "PATCH", path: "/api/v1/claims/" + id }],
    );
    // Lose the browser response only after the service actually commits.
    // A pending marker must stop the rest of the batch and survive reload.
    const dropped = [];
    const interrupt = async (route) => {
      if (route.request().method() === "GET") return route.continue();
      const response = await route.fetch();
      dropped.push(response.status());
      await route.abort();
    };
    const reconnect = async () => {
      await page.reload();
      await signIn();
      await page.locator("#pending").waitFor();
      await page.locator("#results tbody tr").first().waitFor();
      assert.equal(await page.locator("#selection").isVisible(), false);
    };
    const confirmReview = async () => {
      page.once("dialog", (d) => d.accept());
      await click("I verified the result");
      await page.locator("#pending").waitFor({ state: "hidden" });
    };
    await page
      .locator("#status")
      .filter({ hasText: /Saved / })
      .waitFor();
    await page.getByLabel("Select this page").check();
    await click("Edit selected");
    await batch.getByLabel("Quantity (required)").fill("61");
    await click("Review changes", batch);
    const recordsURL = base + "/api/v1/claims/*";
    await page.route(recordsURL, interrupt);
    await click("Apply changes", batch);
    await batch.getByText("Unknown outcome", { exact: true }).waitFor();
    await batch.getByText(/Skipped · verify/).waitFor();
    await click("Close", batch);
    await reconnect();
    const reviewed = (await request("maker", "GET")).data;
    assert.equal(reviewed.filter((r) => r.quantity === 61 && r.version === 5).length, 1);
    assert.equal(reviewed.filter((r) => [20, 45].includes(r.quantity) && r.version === 4).length, 1);
    await confirmReview();
    await page.unroute(recordsURL, interrupt);
    assert.deepEqual(dropped, [200]);

    const restrictedAssets = assets;
    assets = output;
    await page.reload();
    await signIn();
    await click("Files " + other);
    await files.getByText(/0 files/).waitFor();
    await chooser.setInputFiles(item);
    await page.route(racingURL, interrupt);
    await click("Upload", files);
    await files.getByText(/Save outcome unknown/).waitFor();
    assert.ok(await btn("Upload", files).isDisabled());
    page.once("dialog", (d) => d.accept());
    await click("Close", files);
    await reconnect();
    assert.ok(await btn("Add record").isDisabled());
    const savedFiles = (await request("maker", "GET", "/" + other + "/files")).data;
    assert.equal(savedFiles.length, 1);
    assert.equal(
      savedFiles[0].sha256,
      require("node:crypto").createHash("sha256").update(item.buffer).digest("hex"),
    );
    await confirmReview();
    assert.deepEqual(dropped, [200, 201]);
    assets = restrictedAssets;
    // A wider layout copied from a different bundle cannot add inputs.
    fs.writeFileSync(path.join(assets, "layout.json"), layout);
    await page.reload();
    await page.getByText(/Cannot open this administration bundle/).waitFor();
    assert.equal(await page.locator("#access").isVisible(), false);
    assert.deepEqual(errors, []);
  });
