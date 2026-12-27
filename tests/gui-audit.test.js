const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const hash = (line) => createHash("sha256").update(line).digest("hex");
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-audit-head-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const admin = require("../gui/admin")({
    root,
    stateDir: root,
    read: () => {
      throw Error("read service unnecessary");
    },
  });
  t.after(admin.close);
  const file = path.join(root, "console-activity.ndjson");
  const id = randomUUID();
  function simulate(state) {
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : [];
    const content = {
      id,
      description: "POST /records",
      state,
      at: new Date().toISOString(),
      previous: lines.length ? hash(lines.at(-1)) : "",
    };
    fs.appendFileSync(file, JSON.stringify({ ...content, checksum: hash(JSON.stringify(content)) }) + "\n");
  }
  return { admin, file, simulate };
}
test("audit detects truncation and earlier checkpoints survive new receipts", async (t) => {
  const { admin, file, simulate } = fixture(t);
  assert.equal((await admin({ action: "activity" })).checkpoint, null);
  simulate("pending");
  const first = await admin({ action: "activity" });
  assert.match(first.checkpoint, /^KP1\.[a-f0-9]{24}\.1\.[a-f0-9]{64}$/);
  const original = fs.readFileSync(file);
  simulate("complete");
  const second = await admin({ action: "activity" });
  assert.equal(second.total, 2);
  const verify = (checkpoint) => admin({ action: "verify-checkpoint", checkpoint });
  assert.equal((await verify(first.checkpoint)).verified, 1);
  await assert.rejects(verify(""), /checkpoint/);
  await assert.rejects(verify(first.checkpoint + ".bad"), /checkpoint/);
  const other = fixture(t);
  await assert.rejects(
    other.admin({ action: "verify-checkpoint", checkpoint: first.checkpoint }),
    /checkpoint/,
  );
  fs.writeFileSync(file, original);
  await assert.rejects(admin({ action: "activity" }), /verification failed/);
});
test("a replaced receipt history cannot match an independently retained checkpoint", async (t) => {
  const { admin, file, simulate } = fixture(t);
  simulate("pending");
  const { checkpoint } = await admin({ action: "activity" });
  fs.unlinkSync(file);
  simulate("complete");
  await assert.rejects(admin({ action: "activity" }), /verification failed/);
  fs.unlinkSync(path.join(path.dirname(file), "activity-head.json"));
  await assert.rejects(admin({ action: "verify-checkpoint", checkpoint }), /checkpoint/);
});
