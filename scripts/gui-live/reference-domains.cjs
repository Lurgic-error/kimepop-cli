// Opt-in check for the local reference benchmark. Exercise the real map and
// schema routes. No project code, database or network service runs here.
const { performance } = require("node:perf_hooks");
const { isDeepStrictEqual: same } = require("node:util");
const path = require("node:path");

async function verifyDomainFilters(page, design, output) {
  const a = design.architecture;
  const domains = [...new Set(a.services.flatMap((s) => s.domains))].sort();
  const assert = (ok, message) => {
    if (!ok) throw Error(message);
  };
  assert(domains.length === 37, "Review the registered reference domain set.");
  const side = page.locator(".arch-side");
  const stage = page.locator(".architecture-stage");
  const timings = [];
  let previous = "All domains",
    moduleCount = 0,
    references = 0,
    jumps = 0;
  for (const domain of domains) {
    const owners = a.services.filter((s) => s.domains.includes(domain));
    const resources = a.resources.filter((m) => m.logicalDomain === domain);
    assert(owners.length === 1 && resources.length === 3, "Review domain ownership and module counts.");
    const owner = owners[0];
    const start = performance.now();
    await side.getByRole("button", { name: "Domain · " + previous, exact: true }).press("Enter");
    await page.getByRole("option", { name: domain, exact: true }).press("Enter");
    const region = side.getByRole("region", { name: "Modules in " + domain, exact: true });
    await region.waitFor();
    timings.push(performance.now() - start);
    const cards = await stage
      .locator(".arch-node:visible")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("aria-label")));
    assert(same(cards, [owner.label]), "Domain filter selected the wrong service.");
    const expected = [];
    let jump;
    for (const r of resources) {
      const m = design.modules.find((m) => (m.service || design.name) === r.service && m.name === r.name);
      assert(r.service === owner.name && m, "Wrong module identity.");
      const title = owner.name + " / " + m.name;
      expected.push(title);
      for (const f of m.fields.filter((f) => f.type === "ref")) {
        assert(
          resources.some((res) => res.name === f.arg),
          "Review the reference target.",
        );
        const caption = title + "." + f.name + " → " + f.arg;
        expected.push(caption);
        if (m.name === "crmSurvey") jump = { caption, module: m.name, id: r.fields[f.name] };
        references++;
      }
      moduleCount++;
    }
    assert(
      expected.length === 5 &&
        same((await region.getByRole("button").allInnerTexts()).sort(), expected.sort()),
      "Map rows differ from registered modules or local references.",
    );
    await side.getByText("No relationships documented", { exact: true }).waitFor();
    if (jump) {
      const ref = region.getByRole("button", { name: jump.caption, exact: true });
      await ref.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(output, "crm.png") });
      await ref.press("Enter");
      await page.waitForURL(/view=schema/);
      const q = new URL(page.url()).searchParams;
      assert(
        q.get("memberId") === owner.id && q.get("module") === jump.module && q.get("focusField") === jump.id,
        "The diagram jump lost the source field identity.",
      );
      await page.goBack();
      await ref.waitFor();
      await page.waitForFunction((text) => document.activeElement?.textContent.trim() === text, jump.caption);
      jumps++;
    }
    previous = domain;
  }
  assert(moduleCount === 111 && references === 74 && jumps === 1, "Incomplete domain traversal.");
  await side.getByRole("button", { name: "Clear filters", exact: true }).click();
  await stage
    .locator(".arch-node:visible")
    .nth(a.services.length - 1)
    .waitFor();
  assert(
    (await stage.locator(".arch-node:visible").count()) === a.services.length,
    "Clear filters lost services.",
  );
  timings.sort((a, b) => a - b);
  return {
    domains: domains.length,
    assignedModules: moduleCount,
    localReferences: references,
    serviceRelationships: 0,
    fieldJumpAndBack: jumps,
    medianMs: Math.round(timings[18]),
    p95Ms: Math.round(timings[35]),
    maxMs: Math.round(timings[36]),
  };
}
module.exports = { verifyDomainFilters };
