const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const fixture = require("./workspace-fixture.cjs");

test("Local sign-in requires the selected workspace, never a member or a path supplied by the page", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-sign-in-route-"));
  const previous = process.env.KIMEPOP_GUI_HOME;
  t.after(() => {
    if (previous) process.env.KIMEPOP_GUI_HOME = previous;
    else delete process.env.KIMEPOP_GUI_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });
  process.env.KIMEPOP_GUI_HOME = home;
  const { origin, request, pick, read, root } = await fixture(t, "go", "standalone");
  const { revision } = await read();
  const info = { action: "list", revision };
  const route = "/workspace-access";
  await request(route, info, 403, "");
  for (const name of ["catalog", "vendors", "identity"]) {
    const member = await request("/service", { name, revision });
    await request(route, info, 403, member.session);
    await request(route, { action: "review", revision, name }, 403, member.session);
  }
  const token = await pick();
  const wrong = await fetch(origin + route, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://example.invalid",
      "X-Kimepop-Session": token,
    },
    body: JSON.stringify(info),
  });
  assert.equal(wrong.status, 403);
  await request(route, { ...info, root }, 422);
  assert.equal((await request(route, info)).owner, "identity");
  fs.renameSync(root, root + "-prior");
  fs.mkdirSync(root);
  await request(route, info, 422);
});
