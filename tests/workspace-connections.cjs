const assert = require("node:assert/strict");
const { channel } = require("node:diagnostics_channel");
const test = require("node:test");
const setup = require("./workspace-fixture.cjs");

test("workspace setup cannot reuse expired sockets across synchronous fixture work", async (t) => {
  // Observe only this fixture's routes and connection policy. Never log tokens.
  const events = channel("http.server.request.start");
  const requests = [];
  function record({ request }) {
    if (request.method !== "POST") return;
    requests.push({ route: request.url, connection: request.headers.connection });
  }
  events.subscribe(record);
  t.after(() => events.unsubscribe(record));

  const app = await setup(t, "node");
  const { revision } = await app.read();
  const { session } = await app.request("/service", { revision, name: "catalog" });
  // Stand in for slow synchronous CLI migration without using a busy loop.
  // Exceed the ordinary 5s idle timeout and the server's 1s timeout buffer.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6800);
  const child = await app.request("/project", {}, 200, session);
  assert.equal(child.design.name, "catalog");
  const reopened = await app.request("/service", { revision, name: "catalog" });
  assert.ok(reopened.session === session, "The same workspace retains its selected child across sockets.");
  await app.request("/project", {}, 403, "");
  assert.deepEqual(requests.map((r) => r.route), [
    "/generate", "/choose", "/project", "/service", "/project", "/service", "/project",
  ]);
  assert.deepEqual(requests.filter((r) => r.connection !== "close").map((r) => r.route), []);
});
