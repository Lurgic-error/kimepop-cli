const test = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("./workspace-fixture.cjs");
const path = require("node:path");
const fs = require("node:fs");

test("A service directory belongs to both the selected parent and the original open member", async (t) => {
  const { request, pick, read, root } = await fixture(t, "go", "standalone");
  const { revision, services } = await read();
  const { session: member } = await request("/service", { revision, name: "catalog" });
  const q = { action: "directory", name: "catalog", member };
  const directory = await request("/service", q);
  assert.deepEqual(directory, { services });
  await request("/service", q, 403, member);
  await request("/service", q, 422, await pick());
  await request("/service", { ...q, name: "vendors" }, 422);
  await request("/service", { ...q, member: undefined }, 422);
  await request("/service", { ...q, member: [] }, 422);
  await request("/service", { ...q, folder: root }, 422);
  const folder = path.join(root, "services", "catalog");
  fs.renameSync(folder, folder + "-old");
  fs.cpSync(folder + "-old", folder, { recursive: true });
  await request("/service", q, 422);
});
