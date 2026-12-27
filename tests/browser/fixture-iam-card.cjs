const assert = require("node:assert/strict");

// A protected module's only project action opens IAM. Its corner changes
// personal geometry. Keep the allowlist exact so an editor cannot slip in.
module.exports = async function checkIAMCard(card, name, { editing = false } = {}) {
  await card.getByText("Managed by IAM", { exact: true }).waitFor();
  const labels = await card
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((button) => [button.getAttribute("aria-label"), button.classList.contains("map-resize")]),
    );
  const allowed = [["Manage " + name, false]];
  if (!editing) allowed.push(["Resize " + name, true]);
  assert.deepEqual(labels, allowed);
  assert.equal(await card.evaluate((n) => !!n.closest(".schema-editing")), editing);
  assert.equal(await card.locator("input, textarea, select, [contenteditable=true]").count(), 0);
  const handle = card.getByRole("button", { name: "Manage " + name, exact: true });
  for (const attr of ["title", "aria-description"]) {
    const help = await handle.getAttribute(attr);
    assert.match(help, /drag to move/i);
    assert.doesNotMatch(help, /to connect/i);
  }
};
