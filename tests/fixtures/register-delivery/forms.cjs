// Synthetic actors and data. The client, portal, server and database are real.
const { readFileSync } = require("node:fs")
const { chromium } = require("playwright")
const assert = require("node:assert/strict")
const input = JSON.parse(readFileSync(0, "utf8"))
const web = process.env.KP_TEST_WEB
async function run() {
  const agent = await chromium.launch({ executablePath: process.env.KP_BROWSER || undefined })
  const page = await agent.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on("pageerror", (e) => errors.push(e.name))
  page.on("dialog", (d) =>
    d.type() === "beforeunload" || d.message() === "Remove this entry?" ? d.accept() : d.dismiss(),
  )
  try {
    await page.route(input.origin + "/", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="en"><meta charset="utf-8"><style>body{margin:0}</style><div id="root"></div></html>',
      }),
    )
    await page.route(/\/dist\/(staff\/|portals\/staff\/)?[a-zA-Z0-9]+\.js$/, (r) =>
      r.fulfill({
        contentType: "application/javascript",
        body: readFileSync(web + new URL(r.request().url()).pathname),
      }),
    )
    await page.goto(input.origin)
    async function load() {
      await page.addStyleTag({ content: readFileSync(web + "/dist/portals/staff/index.css", "utf8") })
      await page.evaluate(async ({ tokens, object, basis, projection, revision }) => {
        const { createClient } = await import("/dist/staff.js")
        const { mount } = await import("/dist/portals/staff/index.js")
        const values = {
          office: object,
          "fields.territory": object,
          "fields.utility": object,
          "fields.class_code": "domestic",
          "fields.service_mix": "water",
          "fields.customer_class": "domestic",
          "fields.currency": "TZS",
          "items[].component": "consumption",
          "items[].unit": "m3",
          "attachments[]": projection,
          assessmentId: basis,
          authorityEvidence: basis,
          signedDocument: projection,
          findingsEvidence: object,
          ruleVersion: basis,
        }
        window.start = (actor) => {
          window.stopPortal?.()
          const api = createClient({ origin: location.origin, token: async () => tokens[actor] })
          window.probe = async (op, version) => {
            const body =
              op === "OP026_record"
                ? {
                    outcome: "recommend",
                    revisionId: revision,
                    assessmentId: basis,
                    reasonCode: "verified",
                    authorityEvidence: basis,
                    signedDocument: projection,
                  }
                : { position: "supported", findingsEvidence: object, ruleVersion: basis }
            try {
              await api.call(op, {
                path: { matterId: object },
                header: { "Idempotency-Key": crypto.randomUUID(), "If-Match": '"' + version + '"' },
                body,
              })
              return 200
            } catch (e) {
              return e.status
            }
          }
          window.stopPortal = mount(document.getElementById("root"), {
            account: actor,
            visible: ["OP030", "OP026"],
            read: api.read,
            business: {
              scope: "pilot-" + actor,
              create: actor === "maker" ? ["OP030", "OP026"] : [],
              choices: (_, key) =>
                values[key]
                  ? [
                      {
                        value: values[key],
                        label: key === "attachments[]" ? "Invoice v2 PDF 42 KB" : key + " · verified",
                      },
                    ]
                  : undefined,
              send: async (op, args) => {
                if (window.reject) {
                  window.reject = false
                  throw { status: 403, uncertain: false }
                }
                if (window.stale) {
                  window.stale = false
                  args.header["If-Match"] = '"1"'
                }
                if (window.hold) return new Promise(() => {})
                const result = await api.command(op, args)
                if (window.lose) {
                  window.lose = false
                  throw { uncertain: true }
                }
                return result
              },
              check: async ({ operation, key }) => {
                if (window.lookup === "hold") return new Promise(() => {})
                if (window.lookup) return window.lookup
                const reply = await fetch("/fixture/status", {
                  headers: { Authorization: "Bearer " + tokens[actor], Operation: operation, Attempt: key },
                })
                return reply.ok ? "received" : "unavailable"
              },
            },
          })
        }
      }, input)
    }
    const actor = (a) => page.evaluate((a) => window.start(a), a)
    const editor = page.locator(".editor")
    const button = (name, root = page) => root.getByRole("button", { name, exact: true })
    const click = (name) => button(name).click()
    const nav = (id) => page.locator("nav a").filter({ hasText: id }).click()
    const field = (k) => editor.locator('[data-field="' + k + '"]')
    const text = (k) => field(k).locator("input,textarea")
    const fill = (k, v) => text(k).fill(v)
    const pick = async (k, label) => {
      await field(k).locator(".choice>button").click()
      const list = field(k).getByRole("option")
      await (label ? list.filter({ hasText: label }) : list.first()).click()
    }
    const version = async (v) =>
      page
        .locator(".detail dd")
        .nth(2)
        .filter({ hasText: new RegExp("^" + v + "$") })
        .waitFor()
    async function review() {
      await click("Review")
      const commit = editor.locator("footer .primary")
      if (await editor.locator("[aria-invalid=true]").count())
        throw Error(
          "Invalid " +
            (await editor
              .locator("[data-field]:has([aria-invalid=true])")
              .evaluateAll((xs) => xs.map((x) => x.dataset.field))),
        )
      await editor.getByRole("checkbox").waitFor()
      assert(await commit.isDisabled())
      await editor.getByRole("checkbox").check()
    }
    async function save(v) {
      await review()
      await editor.locator("footer .primary").click()
      if (v) await version(v)
    }
    async function size(width, tag) {
      await page.setViewportSize({ width, height: width === 320 ? 600 : 900 })
      await page.evaluate(
        (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : "100%"),
        width,
      )
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await page.evaluate(() => window.scrollTo(0, 0))
      if (process.env.KP_TEST_SHOTS)
        await page.screenshot({
          path: process.env.KP_TEST_SHOTS + "/" + tag + "-" + width + ".png",
          fullPage: true,
        })
    }
    let retried = false
    async function create(id) {
      await actor("maker")
      await nav(id)
      await click("New draft")
      assert.equal(await text("sector").inputValue(), "")
      await click("Review")
      assert((await editor.locator("[aria-invalid=true]").count()) > 0)
      await fill("sourceAt", "2026-01-01T00:00:00Z")
      await fill("sector", "water")
      const office = field("office").locator(".choice>button")
      await office.press("ArrowDown")
      await page.getByRole("combobox").press("Escape")
      assert(await office.evaluate((x) => x === document.activeElement))
      await office.press("ArrowDown")
      await page.getByRole("combobox").press("Enter")
      await pick("fields.territory")
      if (id === "OP026") {
        for (const k of ["utility", "class_code", "service_mix"]) await pick("fields." + k)
        if (!retried) {
          retried = true
          await page.evaluate(() => (window.hold = true))
          await save()
          await button("Waiting…").waitFor()
          await page.reload()
          await load()
          await actor("maker")
          await page.evaluate(() => (window.lookup = "rejected"))
          await click("Check status")
          await page.getByText(/Not saved/).waitFor()
          return create(id)
        }
      } else {
        await fill("fields.volume", "10")
        await fill("fields.billed_from", "2026-01-01")
        await fill("fields.billed_to", "2026-01-31")
        await pick("fields.currency")
        await pick("fields.customer_class")
        await click("Add Items")
        await pick("items[0].component")
        await pick("items[0].unit")
        await fill("items[0].quantity", "10")
        await fill("items[0].billed", "18,800,000.50")
        await click("Add Attachments")
        await pick("attachments[0]")
        await click("Add Attachments")
        await pick("attachments[1]")
        await click("Review")
        await editor.getByText("Remove duplicate evidence").waitFor()
        await click("Remove 2")
        assert.equal(await field("attachments[1]").count(), 0)
        assert(
          await page.evaluate(() => {
            const ids = [...document.querySelectorAll("[id]")].map((x) => x.id)
            return new Set(ids).size === ids.length
          }),
        )
        await review()
        await editor.getByText("18,800,000.50").waitFor()
        await click("Back to edit")
        await page.locator(".locale button[lang=sw]").click()
        for (const w of [820, 320]) await size(w, "form")
        await page.locator(".language select").selectOption("en")
        await size(1440, "form")
        await page.evaluate(() => (window.reject = true))
        await save()
        await page.getByText(/Access denied/).waitFor()
        await click("Back to edit")
        assert.equal(await text("sector").inputValue(), "water")
      }
      await save(1)
    }
    async function submit(v) {
      await click("Submit for review")
      await save(v)
    }
    async function assess(v) {
      await actor("reviewer")
      await click("Save assessment")
      await pick("position", "supported")
      await pick("findingsEvidence")
      await pick("ruleVersion")
      await save(v)
    }
    async function decision(outcome) {
      await click("Record decision")
      for (const k of ["assessmentId", "authorityEvidence", "signedDocument"]) await pick(k)
      await pick("outcome", outcome)
      await fill("reasonCode", "verified")
    }
    await load()
    await create("OP030")
    await click("Edit draft")
    await fill("fields.volume", "14")
    await click("Reset")
    assert.equal(await text("fields.volume").inputValue(), "10")
    await fill("fields.volume", "12")
    await save(2)
    await submit(3)
    assert.equal(await page.evaluate(() => window.probe("OP030_assess", 3)), 403)
    await actor("reviewer")
    await click("Return for correction")
    await click("Add Issue Codes")
    await fill("issueCodes[0]", "volume")
    await fill("explanation", "Correct the volume")
    const before = page.url()
    await page.evaluate(() => history.back())
    await page.waitForURL(before)
    await nav("OP026")
    await page.waitForURL(before)
    assert.match(await page.locator("nav [aria-current=page]").innerText(), /OP030/)
    await text("explanation").press("Escape")
    await click("Close")
    assert.equal(await text("explanation").inputValue(), "Correct the volume")
    await save(4)
    assert.match(await page.locator(".timeline li").last().innerText(), /volume/)
    await actor("maker")
    await click("Edit draft")
    await fill("fields.volume", "18.80")
    await page.evaluate(() => (window.stale = true))
    await save()
    await page.getByText(/Version conflict/).waitFor()
    await click("Back to edit")
    assert.equal(await text("fields.volume").inputValue(), "18.80")
    await save(5)
    await submit(6)
    await assess(7)
    await decision("match")
    await page.evaluate(() => (window.lose = true))
    await save()
    await button("Check status").waitFor()
    assert(
      await page.evaluate(
        () =>
          Object.keys(JSON.parse(sessionStorage.getItem("kp.attempt.v1.pilot-reviewer")))
            .sort()
            .join() === "key,operation",
      ),
    )
    await page.evaluate(() => (window.lookup = "pending"))
    await click("Check status")
    await page.getByText("Still pending.").waitFor()
    await page.evaluate(() => (window.lookup = "hold"))
    await click("Check status")
    assert(await button("Check status").isDisabled())
    await page.reload()
    await load()
    await actor("reviewer")
    await version(8)
    await page.evaluate(() => (window.lookup = "unavailable"))
    await click("Check status")
    await page.getByText("Status unavailable.").waitFor()
    await page.evaluate(() => (window.lookup = null))
    await Promise.all([page.waitForEvent("load"), click("Check status")])
    await load()
    await actor("reviewer")
    await version(8)
    assert.equal(await button("Check status").count(), 0)
    assert.equal(await page.locator(".timeline li").count(), 8)
    assert.match(await page.locator(".timeline li").last().innerText(), /verified/)
    await page.getByText("18.80", { exact: true }).waitFor()
    await page.getByText("Invoice v2 PDF 42 KB", { exact: true }).waitFor()

    // Simulate a request that never reaches the owner, then reload mid-send.
    await actor("maker")
    await nav("OP026")
    await click("New draft")
    await click("Close")
    await page.waitForFunction(() => document.activeElement.textContent === "New draft")
    await create("OP026")
    await submit(2)
    await assess(3)
    assert.equal(await page.evaluate(() => window.probe("OP026_record", 3)), 403)
    assert.equal(await button("Record decision").count(), 0)
    await actor("signer")
    await decision("recommend")
    await review()
    await size(320, "decision")
    await size(1440, "decision")
    const tracks = await editor
      .locator(".fieldGrid > div > small").filter({ hasText: /^(Outcome|Reason Code|Revision Id)$/ })
      .evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect().top))
    assert(tracks.length === 3 && Math.max(...tracks) - Math.min(...tracks) <= 1, "review labels misaligned")
    await click("Record decision")
    await version(4)
    assert.equal(await page.locator(".timeline li").count(), 4)
    assert.match(await page.locator(".timeline li").last().innerText(), /verified/)
    assert.equal(await button("Record decision").count(), 0)
    assert.deepEqual(errors, [])
    console.log("OP030 correction, recovery and OP026 separate approval passed")
  } catch (e) {
    console.error(
      e.name,
      e.message.split("\n").slice(0, 3).join(" ").slice(0, 200),
      e.stack
        .split("\n")
        .filter((x) => x.includes("forms.cjs"))
        .slice(0, 3)
        .join(" "),
      errors,
    )
    console.error(await page.locator("main [role=alert]:visible,main h2:visible").allTextContents())
    process.exitCode = 1
  } finally {
    await agent.close()
  }
}
run().catch((e) => {
  console.error(e.name)
  process.exitCode = 1
})
