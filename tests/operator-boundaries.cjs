const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("./fixtures/privacy-inventory.cjs");

test("private operator requests need the local project and a single, small action", async (t) => {
  const { gui } = await fixture(t, "node");
  const post = async (route, body, session = gui.session) => {
    const res = await fetch(gui.origin + route, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-kimepop-session": session,
        origin: gui.origin,
      },
      body,
    });
    await res.text();
    return res.status;
  };
  for (const route of ["/archive-operator"]) {
    assert.equal(await post(route, "{}", ""), 403);
    assert.equal(await post(route, '{"action":"status","action":"status"}'), 400);
    assert.equal(await post(route, '{"action":"status","x":{"nested":"value"}}'), 400);
    assert.equal(await post(route, JSON.stringify({ action: "status", id: "x".repeat(512) })), 400);
  }
  // This action is invalid. It must reach privacy validation, while other
  // routes keep their own smaller transport limits.
  const large = JSON.stringify({ action: "invalid", input: "A".repeat((8 << 20) + 4) });
  assert.equal(await post("/source/privacy", large), 422);
  assert.equal(await post("/source/workflow", large), 413);
});
