// Measure the generated page, including 200% text separately from viewport width.
const assert = require("node:assert/strict");
const path = require("node:path");

module.exports = async function verifyRegisterLayout(page) {
  const failures = [];
  const summary = page.getByRole("region", { name: "Register summary" });
  await summary.waitFor();
  for (const [width, height, font] of [
    [1807, 1315, 16],
    [1120, 780, 16],
    [768, 900, 16],
    [320, 740, 16],
    [320, 740, 32],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      (size) => (document.documentElement.style.fontSize = size === 32 ? "200%" : ""),
      font,
    );
    const result = await summary.evaluate((region) => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const metric = region.getBoundingClientRect();
      const style = getComputedStyle(region);
      const title = box("section h1");
      const buttons = [...document.querySelectorAll("section .bar button")]
        .filter((b) => b.offsetWidth)
        .map((b) => b.getBoundingClientRect());
      const stacked = buttons.some((b) => b.top >= title.bottom);
      const header = box("section .bar");
      const inset = parseFloat(getComputedStyle(document.querySelector("section .bar")).paddingRight);
      const last = buttons.at(-1);
      const close = (a, b) => Math.abs(a - b) <= 1;
      const values = Array.from(region.children, (item) => item.getBoundingClientRect());
      const counts = new Map();
      for (const value of values) {
        const row = Math.round(value.top + value.height / 2);
        counts.set(row, (counts.get(row) || 0) + 1);
      }
      return {
        balanced: new Set(counts.values()).size === 1,
        grouped: buttons.every(
          (b, i) =>
            !i ||
            b.top >= buttons[i - 1].bottom ||
            close(b.left - buttons[i - 1].right, parseFloat(style.fontSize) * 0.75),
        ),
        fits: document.documentElement.scrollWidth <= innerWidth,
        text: parseFloat(getComputedStyle(document.body).fontSize),
        joins: close(box("#search").bottom, metric.top) && close(box("#rows").top, metric.bottom),
        uniform: style.borderTopWidth === "0px" && style.borderRadius === "0px",
        aligned: close(metric.left, box("#rows").left) && close(metric.right, box("#rows").right),
        actions:
          !buttons.length ||
          (close(last.right, header.right - inset) &&
            buttons.every((b) =>
              stacked ? b.top >= title.bottom : close(b.top + b.height / 2, title.top + title.height / 2),
            )),
        targets: buttons.every((b) => b.height >= 44),
      };
    });
    console.log("portal", width, height, result.text);
    for (const [key, value] of Object.entries(result)) {
      if (key === "text" ? value !== font : !value) failures.push({ width, font, key });
    }
    if (process.env.KP_EVIDENCE)
      await page.screenshot({
        path: path.join(process.env.KP_EVIDENCE, "portal-" + width + "-" + font + ".png"),
        timeout: 60000,
        fullPage: true,
      });
  }
  assert.deepEqual(failures, []);
};
