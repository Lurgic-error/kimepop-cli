const assert = require("node:assert/strict");

// Start with one selected card and Layout tools open. Leave both as found.
// Move just that card far enough away to pan both axes on each surface.
async function verifyMinimap({ page, root = page, settle, shot, position, camera }) {
  const b = (name) => root.getByRole("button", { name, exact: true }).first();
  const viewPort = root.locator(".map-viewport");
  const closeTo = (actual, expected, why = "") =>
    assert.ok(Math.abs(actual - expected) <= 2, why + " expected " + expected + ", got " + actual);
  const start = await position();
  await b("Position and size").press("Enter");
  const dialog = page.locator(".map-size-dialog");
  await dialog.getByLabel("X (px)").fill("2212");
  await dialog.getByLabel("Y (px)").fill("1561");
  await dialog.getByRole("button", { name: "Apply changes", exact: true }).click();
  await settle();
  const positioned = await position();
  await b("Minimap").click();
  await b("Layout tools").click();
  const mini = page.locator(".map-mini");
  await mini.scrollIntoViewIfNeeded();
  const read = () => viewPort.evaluate((v) => [v.scrollLeft, v.scrollTop]);
  // Put the viewport in the middle, then grab it off-centre. It must move
  // by the pointer delta, with no jump to centre on pointerup.
  const extent = await viewPort.evaluate((v) => {
    v.scrollTo((v.scrollWidth - v.clientWidth) / 2, (v.scrollHeight - v.clientHeight) / 2);
    return [v.scrollWidth, v.scrollHeight];
  });
  await settle();
  const last = await read(),
    saved = await camera?.();
  assert.ok(last[0] > 400 && last[1] > 200, "the fixture must overflow both axes");
  const m = await mini.boundingBox();
  const x = Math.floor(m.x + m.width / 2) - 6,
    y = Math.floor(m.y + m.height / 2) - 3;
  const scale = Math.min((m.width - 8) / extent[0], (m.height - 8) / extent[1]);
  const move = async () => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 11, y + 6, { steps: 4 });
    await settle();
    const during = await read();
    closeTo(during[0] - last[0], 11 / scale, "horizontal motion before release");
    closeTo(during[1] - last[1], 6 / scale, "vertical motion before release");
    if (camera) assert.deepEqual(await camera(), saved, "a preview must not replace the saved view");
    return during;
  };
  await move();
  await shot("minimap-drag");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await settle();
  assert.deepEqual(await read(), last);
  if (camera) assert.deepEqual(await camera(), saved);
  const during = await move();
  await page.mouse.up();
  await settle();
  assert.deepEqual(await read(), during, "release must not jump to the pointer");
  if (camera) {
    const after = await camera();
    closeTo(after.left - saved.left, during[0] - last[0]);
    closeTo(after.top - saved.top, during[1] - last[1]);
  }
  await mini.press("ArrowLeft");
  await settle();
  closeTo((await read())[0], during[0] - 80);
  await mini.click({ position: { x: 5, y: 5 } });
  await settle();
  assert.deepEqual(await read(), [0, 0], "a click still centres the chosen area");
  assert.deepEqual(await position(), positioned);

  await b("Layout tools").click();
  await b("Minimap").click();
  await b("Undo layout").press("Enter");
  await settle();

  assert.deepEqual(await position(), start, "panning should leave the card edit as the next undo");
}
module.exports = { verifyMinimap };
