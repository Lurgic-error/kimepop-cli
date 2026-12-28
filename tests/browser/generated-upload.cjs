const { test } = require("node:test");
const { browserType } = require("./fixture-engine.cjs");
const path = require("node:path");
const assert = require("node:assert/strict");

// Exercise file selection separately from the real transfer, access, checksum
// and revocation checks in scripts/acceptance/regulatory.cjs.
test("portal file selection keeps limits, metadata and a keyboard target at enlarged text", async (t) => {
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 690 } });
  page.setDefaultTimeout(5000);
  const row = { id: "A1", name: "EX-01", status: "draft" };
  const register = {
    id: "id",
    title: "Claims",
    path: "/api",
    fields: [{ name: "name", type: "string" }],
    commands: [],
    documents: { field: "evidence", upload: true, minutes: 30, document: { formats: ["txt"], maxKiB: 7680 } },
  };
  const replies = { "/portal/registers": [register], "/api": [row], "/api/A1": row, "/api/A1/files": [] };
  const writes = [];
  await page.route("http://portal.test/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (req.method() !== "GET") writes.push(req.method());
    if (Object.hasOwn(replies, url.pathname))
      return route.fulfill({ json: { data: replies[url.pathname] }, headers: { ETag: '"1"' } });
    return route.fulfill({
      path: path.resolve(
        __dirname,
        "../../internal/core/portal",
        path.basename(url.pathname) || "index.html",
      ),
    });
  });
  await page.goto("http://portal.test/");
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await page.getByRole("button", { name: "EX-01" }).click();
  await page.getByRole("button", { name: "Document versions" }).press("Enter");
  const input = page.getByLabel("Choose a document");
  const sample = { name: "minutes.txt", mimeType: "text/plain", buffer: Buffer.from("demo") };
  const choose = async () => {
    const event = page.waitForEvent("filechooser");
    await input.click();
    await (await event).setFiles(sample);
  };
  await choose();
  await input.focus();
  await input.scrollIntoViewIfNeeded();
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, "generated-upload-compact.png") });
  assert.ok(
    await input.evaluate(
      (e) => e.parentElement.clientWidth === e.clientWidth && e.parentElement.clientHeight === e.clientHeight,
    ),
  );
  const text = () => page.locator("#material").innerText();
  assert.match(await text(), /Uploading adds a version/);
  assert.match(await text(), /minutes.txt · text\/plain · 4 bytes/);
  await page.getByRole("button", { name: "Clear file" }).press("Enter");
  assert.match(await text(), /7680 KiB/);
  assert.match(await text(), /No file selected/);
  assert.equal(await input.inputValue(), "");
  await choose();
  await page.getByRole("button", { name: "Upload version" }).focus();
  assert.ok(await page.locator("#versions").evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
  assert.deepEqual(writes, []);
});
