const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { runtime } = require("../gui/operation-runtime");

// Use the normal launcher with a controlled, local application. No persisted
// settings, user accounts or external database connections are required.
function service(t, mode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-server-progress-"));
  const stateDir = path.join(root, "state");
  const api = runtime(
    { root, stateDir, env: () => ({ MODE: mode }) },
    () => {},
    () => {},
  );
  t.after(async () => {
    await api.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.mkdirSync(stateDir);
  fs.mkdirSync(path.join(root, "src/core"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/core/events.js"), "exports.eventsHandler = {};");
  fs.writeFileSync(
    path.join(root, "src/db.js"),
    `
    exports.connectDatabase = async () => {
      require("node:fs").writeFileSync("connecting", "yes");
      if (process.env.MODE === "fail") throw Error("fixture-only detail");
      if (process.env.MODE === "stalled") {
        const fs = require("node:fs");
        const repeat = JSON.stringify({ startup: "database" }) + "\\n";
        setInterval(() => fs.writeSync(3, repeat), 500);
      }
      await new Promise(r=>setTimeout(r,process.env.MODE === "slow" ? 17000 : 60000));
    };
    exports.disconnectDatabase = async () => {};
  `,
  );
  fs.writeFileSync(
    path.join(root, "src/app.js"),
    `
    if (process.env.MODE === "slow") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 17000);
    exports.createApp = () => (req,res) => {
      if(req.url === "/ready") return res.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify({success:true}));
      res.writeHead(404).end();
    };
  `,
  );
  const abort = new AbortController();
  return {
    api,
    root,
    abort,
    launch: () => api.start({ runtime: "node", modules: [] }, "fixture", abort.signal, []),
  };
}

test(
  "managed startup waits for a progressing Node service past the old aggregate cutoff",
  { timeout: 95000 },
  async (t) => {
    const { api, launch } = service(t, "slow");
    const phases = new Set();
    const observer = setInterval(() => {
      if (api.status().status === "Starting") phases.add(api.status().stage);
    }, 50);
    try {
      await launch();
      assert.equal(api.status().status, "Running");
      assert.equal(await api.checkHealth(new AbortController().signal), "ready");
      assert.ok(phases.has("Loading application") && phases.has("Connecting database"));
      assert.equal(api.status().stage, undefined);
      assert.equal(await api.stop(), true);
      assert.equal(api.status().status, "Stopped");
    } finally {
      clearInterval(observer);
    }
  },
);
test(
  "an aborted startup never publishes the listener and cleans up its child",
  { timeout: 27000 },
  async (t) => {
    const { api, root, abort, launch } = service(t, "abort");
    const pending = assert.rejects(launch());
    for (let n = 0; n < 100 && !fs.existsSync(path.join(root, "connecting")); n++) await wait(100);
    assert.ok(fs.existsSync(path.join(root, "connecting")));
    assert.equal(api.status().origin, null);
    abort.abort();
    await pending;
    assert.equal(api.status().status, "Stopped");
    assert.deepEqual(
      fs.readdirSync(path.join(root, "state")).filter((name) => name.startsWith("server-")),
      [],
    );
  },
);
test("failed startup names the last stage and withholds project errors", async (t) => {
  const { api, launch } = service(t, "fail");
  const error = await launch().then(
    () => null,
    (e) => e,
  );
  assert.ok(error?.message.includes("database") && !error.message.includes("fixture-only detail"));
  assert.equal(api.status().status, "Stopped");
});

test("repeated database progress cannot extend a stalled startup", { timeout: 85000 }, async (t) => {
  const { api, launch } = service(t, "stalled");
  await assert.rejects(launch(), /timed out.*database/i);
  assert.equal(api.status().status, "Stopped");
});
