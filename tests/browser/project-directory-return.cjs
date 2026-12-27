const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { browserType } = require("./fixture-engine.cjs");
const gui = require("../../gui/server");

const btn = (root, name) => root.getByRole("button", { name, exact: true });
const focused = (locator) => locator.evaluate((el) => document.activeElement === el);
const capture = async (page, name) => {
  if (process.env.KP_EVIDENCE)
    await page.screenshot({ path: path.join(process.env.KP_EVIDENCE, name + ".png") });
};
async function start(t, width = 1440, text = 100) {
  const host = await gui({ port: "0", chooseFolder: null });
  t.after(() => host.close());
  const browser = await browserType.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: width === 320 ? 568 : 760 },
    colorScheme: width === 768 ? "dark" : "light",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(4000);
  const base = "http://127.0.0.1:" + host.address().port;
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.name));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(
    (text) =>
      document.addEventListener(
        "DOMContentLoaded",
        () => (document.documentElement.style.fontSize = text + "%"),
      ),
    text,
  );
  await page.goto(base);
  const editor = page.locator("#editor");
  await editor.locator("h1").waitFor();
  await page.evaluate(() => {
    const original = JSON.parse(localStorage.getItem("kimepop.design.1"));
    for (let i = 1; i <= 14; i++) {
      const draft = { ...original, name: "dispatch-" + String(i).padStart(2, "0") };
      localStorage.setItem("kimepop.service." + crypto.randomUUID(), JSON.stringify(draft));
    }
  });
  const query = editor.getByLabel("Search projects", { exact: true });
  const row = btn(editor, "dispatch-13 · Draft");
  const position = () => editor.evaluate((el) => el.scrollTop);
  const search = async (name) => {
    await page.keyboard.press("Control+k");
    const palette = page.getByLabel("Search tools", { exact: true });
    await palette.fill(name);
    await palette.press("Enter");
  };
  await search("projects");
  await query.fill("dispatch");
  await row.evaluate((el) => {
    el.scrollIntoView({ block: "center" });
    el.focus({ preventScroll: true });
  });
  assert.ok((await position()) > 0);
  const back = async () => {
    await page.goBack();
    await query.waitFor();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await query.inputValue(), "dispatch");
    assert.equal(new URL(page.url()).search, "?view=projects");
  };
  return { page, editor, position, row, query, back, search };
}

test("Projects restores query, main scroll and focused draft after opening another document", async (t) => {
  const { page, row, back, position } = await start(t, 320, 200);
  const initial = await position();
  await capture(page, "before-opening");
  await row.press("Enter");
  await page.getByRole("heading", { name: "dispatch-13", exact: true, level: 1 }).waitFor();
  await back();
  await capture(page, "back-to-projects");
  assert.equal(await position(), initial);
  assert.equal(await focused(row), true);
  assert.equal(await page.evaluate(() => window.scrollY), 0);
});

test("Projects keeps keyboard context across quick search, Back and Forward", async (t) => {
  const { page, row, back, position, search } = await start(t, 768);
  const initial = await position();
  await search("project settings");
  await page.getByRole("heading", { name: "Project settings", level: 1 }).waitFor();
  await back();
  await capture(page, "quick-search-back");
  assert.equal(await position(), initial);
  assert.equal(await focused(row), true);
  await page.goForward();
  await page.getByRole("heading", { name: "Project settings", level: 1 }).waitFor();
  await back();
  assert.equal(await focused(row), true);
});

test("Projects explains a changed or deleted draft and returns focus to the search", async (t) => {
  const { page, editor, back, query } = await start(t);
  for (const [name, reason] of [
    ["dispatch-13", "no longer matches"],
    ["dispatch-12", "no longer available"],
  ]) {
    await btn(editor, name + " · Draft").click();
    await page.getByRole("heading", { name, level: 1, exact: true }).waitFor();
    await page.evaluate((remove) => {
      const key = "kimepop.service." + new URLSearchParams(location.search).get("service");
      if (remove) localStorage.removeItem(key);
      else {
        const v = JSON.parse(localStorage.getItem(key));
        v.name = "renamed";
        localStorage.setItem(key, JSON.stringify(v));
      }
    }, name === "dispatch-12");
    await back();
    await capture(page, name + "-absent");
    assert.equal(await btn(editor, name + " · Draft").count(), 0);
    assert.equal(await focused(query), true);
    assert.equal(
      await query.evaluate((el) => {
        const b = el.getBoundingClientRect();
        return (
          b.top >= document.querySelector("#editor").getBoundingClientRect().top && b.bottom <= innerHeight
        );
      }),
      true,
    );
    await page.getByText(new RegExp(reason)).first().waitFor();
  }
});

test("Projects can recover an expired folder without storing its session key on the source page", async (t) => {
  const { page, query, editor } = await start(t);
  const expired = require("node:crypto").randomUUID();
  await page.evaluate(
    (id) =>
      sessionStorage.setItem("kimepop.recent-projects.1", JSON.stringify([{ id, name: "dispatch-expired" }])),
    expired,
  );
  await page.reload();
  await query.fill("dispatch-expired");
  const row = btn(editor, "dispatch-expired · Project folder");
  await row.waitFor();
  const privateState = async () => {
    const markup = await page.evaluate(
      () => document.body.innerHTML + JSON.stringify(history.state) + location.href,
    );
    assert.ok(!markup.includes(expired) && !markup.includes(expired.slice(-8)));
    assert.equal(new URL(page.url()).search, "?view=projects");
  };
  await privateState();
  await query.press("Enter");
  await editor.getByRole("alert").waitFor();
  await page.goBack();
  await page.getByText(/no longer available in this tab/).waitFor();
  await privateState();
  assert.equal(await row.count(), 0);
  assert.equal(await query.inputValue(), "dispatch-expired");
  assert.equal(await focused(query), true);
});

test("Projects retains readable older folder rows when tab storage is full", async (t) => {
  const { page, query, editor } = await start(t);
  await page.evaluate(() => {
    const key = "kimepop.recent-projects.1";
    sessionStorage.setItem(key, JSON.stringify([{ id: crypto.randomUUID(), name: "dispatch-legacy" }]));
  });
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "kimepop.recent-projects.1") throw new DOMException("full", "QuotaExceededError");
      set.call(this, key, value);
    };
  });
  await page.reload();
  await query.fill("dispatch-legacy");
  assert.equal(await btn(editor, "dispatch-legacy · Project folder").count(), 1);
});
