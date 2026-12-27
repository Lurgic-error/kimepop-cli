const assert = require("node:assert/strict");

// Use a field whose name fits on a line by itself. Check actual line boxes
// so a mid-word wrap cannot pass just because the full string is present.
async function assertFieldLabel(locator, moduleName, fieldName) {
  assert.equal(await locator.innerText(), moduleName + "." + fieldName);
  const lines = await locator.evaluate((element, start) => {
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const tops = new Set();
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      if (start >= node.length) {
        start -= node.length;
        continue;
      }
      const span = document.createRange();
      span.setStart(node, start);
      span.setEnd(node, node.length);
      for (const box of span.getClientRects()) {
        if (box.width > 0) tops.add(Math.round(box.top));
      }
      start = 0;
    }
    return tops.size;
  }, moduleName.length + 1);
  assert.equal(lines, 1, "keep the field name together when it fits on a new line");
}

module.exports = { assertFieldLabel };
