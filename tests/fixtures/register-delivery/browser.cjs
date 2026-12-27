// Credentials live only in the isolated test process and the page's memory.
const { readFileSync } = require("node:fs")
const { pathToFileURL } = require("node:url")
const assert = require("node:assert/strict")
const web = process.env.KP_TEST_WEB
const input = JSON.parse(readFileSync(0, "utf8"))

async function command() {
  const { createClient } = await import(pathToFileURL(web + "/dist/staff.js"))
  const api = createClient({ origin: input.origin, token: async () => input.token })
  const header = { "Idempotency-Key": input.key }
  const data = { header, body: input.body }
  if (input.version > 0) {
    header["If-Match"] = '"' + input.version + '"'
    data.path = { matterId: input.id }
  }
  const result = await api.call("OP030_" + input.op, data)
  assert.equal(result.etag, '"' + (input.version + 1) + '"')
  process.stdout.write(JSON.stringify(result.data))
}

async function browser() {
  const { chromium } = require("playwright")
  const files = { css: readFileSync(web + "/dist/portals/staff/index.css", "utf8") }
  const agent = await chromium.launch({ executablePath: process.env.KP_BROWSER || undefined })
  try {
    const page = await agent.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(7500)
    const errors = []
    page.on("pageerror", (e) => errors.push(e.name))
    await page.route(input.origin + "/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="en"><meta charset="utf-8"><style>body{margin:0}</style><div id="root"></div></html>',
      }),
    )
    await page.route(/\/dist\/(staff\/|portals\/staff\/)?[a-zA-Z0-9]+\.js$/, (route) => {
      const path = new URL(route.request().url()).pathname
      return route.fulfill({ contentType: "application/javascript", body: readFileSync(web + path) })
    })
    await page.goto(input.origin)
    await page.addStyleTag({ content: files.css })

    await page.evaluate(async (token) => {
      const { createClient } = await import("/dist/staff.js")
      const { mount } = await import("/dist/portals/staff/index.js")
      mount(document.getElementById("root"), {
        read: createClient({ origin: location.origin, token: async () => token }).read,
        account: "Pilot · Central",
        visible: ["OP030", "OP031"],
        titles: { OP030: { en: "Bill and fee verification", sw: "Uhakiki wa bili na ada" } },
      })
    }, input.token)
    await page.locator("nav a").first().waitFor()
    assert.equal(await page.locator("nav a").count(), 2)
    const row = page.getByRole("link", { name: "W-014" })
    await page.locator("nav input").fill("OP030")
    await page.locator("nav a").click()
    await row.waitFor()
    await page.locator("form input").fill("missing")
    await page.keyboard.press("Enter")
    await page.getByText("No matches").waitFor()
    await page.locator("form input").fill("W-01")
    await page.keyboard.press("Enter")
    await row.waitFor()
    await page.locator("th button").click()
    await page.locator('th[aria-sort="ascending"]').waitFor()
    await row.focus()
    await page.keyboard.press("Enter")
    await page.locator("dl").waitFor()
    assert.equal(await page.locator("dd").nth(2).textContent(), "4")
    assert.equal(await page.locator("dd").nth(1).textContent(), "Recorded")
    await page.goBack()
    await row.waitFor()
    assert.equal(await page.locator("form input").inputValue(), "W-01")
    assert.equal(await page.locator("th").first().getAttribute("aria-sort"), "ascending")
    assert.equal(await row.evaluate((e) => document.activeElement === e), true)
    await page.locator("button[lang=sw]").click()
    await page.getByText("Imerekodiwa").waitFor()
    assert.equal(await page.locator("button[lang=sw]").getAttribute("aria-pressed"), "true")
    for (const [width, size] of [
      [1440, 100],
      [820, 100],
      [390, 100],
      [320, 200],
    ]) {
      await page.setViewportSize({ width, height: 780 })
      await page.evaluate((n) => (document.documentElement.style.fontSize = n + "%"), size)
      const check = async (name) => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
        assert.ok(overflow <= 1, name + " overflow " + overflow)
        assert.ok(
          await page
            .locator(".locale button")
            .evaluateAll((list) =>
              list.every((b) => b.offsetHeight <= parseFloat(getComputedStyle(b).fontSize) * 3),
            ),
        )
        if (name === "queue")
          assert.equal(
            await page
              .locator(".stage")
              .evaluate((el) => el.offsetHeight < parseFloat(getComputedStyle(el).fontSize) * 2),
            true,
          )
        if (process.env.KP_TEST_SHOTS)
          await page.screenshot({
            path: process.env.KP_TEST_SHOTS + "/" + name + "-" + width + ".png",
            fullPage: true,
          })
      }
      await check("queue")
      await row.click()
      await page.locator("dl").waitFor()
      await check("detail")
      await page.locator("section a").click()
      await row.waitFor()
    }
    await page.locator(".language select").selectOption("en")
    await page.evaluate((id) => (location.hash = "workflow=OP030&record=" + id + "&record=" + id), input.id)
    await page.getByText("This link is invalid or unavailable.").waitFor()
    assert.equal(await page.locator("dl").count(), 0)
    await page.evaluate((id) => (location.hash = "workflow=OP030&record=" + id), input.id)
    await page.locator("dl").waitFor()
    await page.locator("nav input").fill("OP031")
    await page.locator("nav a").click()
    await page.getByText("You do not have access. Check your account.").waitFor()
    assert.equal(await page.locator("dl").count(), 0)
    assert.deepEqual(errors, [])
    console.log("Chromium queue, detail, denial and return passed at 1440, 820, 390 and 320/200%")
  } finally {
    await agent.close()
  }
}

;(input.op ? command() : browser()).catch((err) => {
  // Avoid printing request details or credentials.
  console.error(
    "Client check failed",
    err.name,
    err.status ?? "",
    String(err.stack)
      .split("\n")
      .filter((s) => s.includes("browser.cjs"))
      .slice(0, 2),
  )
  process.exitCode = 1
})
