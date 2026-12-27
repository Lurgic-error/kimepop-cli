const assert = require("node:assert/strict");

// Observe the real response in the browser. Keep counting through reloads so
// a second submission cannot masquerade as a successful status refresh.
module.exports = function confirmation(page, action, revision) {
  const endpoint = new URL("/operations", page.url()).href;
  const matches = (r) => r.method() === "POST" && r.url() === endpoint && r.postDataJSON().action === action;
  let count = 0;
  page.on("request", (r) => {
    if (matches(r)) count++;
  });
  const once = () => assert.equal(count, 1, action + " should have exactly one submission");
  async function accept(activate) {
    assert.equal(count, 0, "Opening a review cannot submit " + action);
    const [response] = await Promise.all([page.waitForResponse((r) => matches(r.request())), activate()]);
    assert.equal(response.status(), 200, action + " must return directly to the editor");
    const sent = response.request().postDataJSON();
    assert.equal(sent.revision, revision);
    assert.equal(sent.confirmed, true);
    assert.ok(sent.id);
    const result = await response.json();
    once();
    return { sent, result };
  }
  async function start(activate) {
    const { sent, result } = await accept(activate);
    assert.equal(sent.prepared, true);
    const runs = result.runs.filter((run) => run.kind === action);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].id, sent.id);
    assert.equal(runs[0].revision, revision);
    return sent;
  }
  return { accept, start, once };
};
