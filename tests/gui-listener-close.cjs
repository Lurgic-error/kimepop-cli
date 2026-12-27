// A browser can finish sending a request on an existing connection as the
// console closes. Exercise real HTTP dispatch with a deterministic interleave.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const gui = require("../gui/server");

test("console shutdown rejects late work without losing live host and origin checks", async (t) => {
  let picked = 0;
  const server = await gui({
    port: "0",
    chooseFolder: async () => {
      picked++;
      return null;
    },
  });
  t.after(() => {
    server.closeAllConnections();
    if (server.listening) server.close();
  });
  const port = server.address().port;
  const authority = "127.0.0.1:" + port;
  const origin = "http://" + authority;
  function request(path, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path,
          method: path === "/" ? "GET" : "POST",
          headers: { host: authority, origin, "content-type": "application/json", ...headers },
          agent: false,
        },
        (res) => {
          res.resume();
          res.once("end", () => resolve({ status: res.statusCode, cache: res.headers["cache-control"] }));
        },
      );
      req.setTimeout(4000, () => req.destroy(Error("Console did not answer.")));
      req.once("error", reject);
      req.end(path === "/" ? undefined : "{}");
    });
  }
  assert.equal((await request("/")).status, 200);
  assert.equal((await request("/choose", { host: "localhost:" + port })).status, 403);
  assert.equal((await request("/choose", { origin: "http://localhost:" + port })).status, 403);
  assert.equal(picked, 0);

  const closed = once(server, "close");
  server.prependOnceListener("request", () => server.close());
  assert.deepEqual(await request("/choose"), { status: 503, cache: "no-store" });
  await closed;
  assert.equal(server.address(), null);
  assert.equal(picked, 0);
});

test("a busy console rejects an overlapping API call before dispatch and still permits receipt checks", async (t) => {
  // Hold a simulated service boundary open. In the browser tests both calls
  // can reach the real service sequentially, which produces a version conflict.
  const dir = require("node:fs").mkdtempSync(
    require("node:path").join(require("node:os").tmpdir(), "kp-busy-"),
  );
  t.after(() => require("node:fs").rmdirSync(dir));
  const actions = [];
  let entered, release;
  const started = new Promise((resolve) => (entered = resolve));
  const pending = new Promise((resolve) => (release = resolve));
  require("../gui/project");
  t.mock.method(require.cache[require.resolve("../gui/project")], "exports", () => ({
    read() {},
    console: {
      close() {},
      async handle(resource, { action }) {
        actions.push([resource, action]);
        if (action === "call") {
          entered();
          await pending;
        }
        return {};
      },
    },
  }));
  const server = await gui({ port: "0", chooseFolder: async () => dir });
  t.after(() => {
    release();
    server.closeAllConnections();
    server.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const post = (route, data = {}, session = "") =>
    fetch(origin + route, {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-kimepop-session": session },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(4000),
    });
  const { session } = await (await post("/choose")).json();
  assert.ok(session);
  const call = { action: "call", route: "PATCH /api/v1/claims/{claimId}", confirmed: true };
  const first = post("/admin", call, session);
  await Promise.race([started, first.then(() => assert.fail("The first request never reached the service."))]);
  try {
    assert.equal((await post("/admin", call)).status, 403);
    const second = await post("/admin", call, session);
    assert.equal(second.status, 409);
    assert.equal(
      await second.text(),
      "The console is busy. This request was not sent. Check the latest record before trying again.",
    );
    const list = await post("/admin", { action: "call", route: "GET /api/v1/claims" }, session);
    assert.equal(list.status, 409);
    assert.equal(
      await list.text(),
      "The console is busy. This request was not sent. Wait for the current task to finish.",
    );
    assert.equal((await post("/admin", { action: "status" }, session)).status, 200);
    assert.deepEqual(actions, [
      ["admin", "call"],
      ["admin", "status"],
    ]);
  } finally {
    release();
    assert.equal((await first).status, 200);
  }
});
