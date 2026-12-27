// These requests stay on a newly generated loopback service and a private SQLite file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { service } = require("./fixtures/workflow-service.cjs");

async function startWrite(origin, env) {
  const data = Buffer.from(JSON.stringify({ quantity: 3, cost: "12.00", evidence: "in flight" }));
  const authorization =
    "Bearer " +
    require("jsonwebtoken").sign({ userId: "writer", permissions: ["claim:create"] }, env.JWT_SECRET, {
      expiresIn: "2m",
    });
  const request = http.request(origin + "/api/v1/claims", {
    method: "POST",
    agent: false,
    timeout: 30000,
    headers: {
      authorization,
      expect: "100-continue",
      "content-type": "application/json",
      "content-length": data.length,
      connection: "close",
    },
  });
  const ready = once(request, "continue");
  const response = new Promise((resolve) => {
    request.on("error", () => resolve(null));
    request.on("timeout", () => request.destroy());
    request.on("response", (res) => {
      let body = "";
      res
        .setEncoding("utf8")
        .on("data", (chunk) => (body += chunk))
        .on("end", () => resolve({ code: res.statusCode, body }))
        .on("error", () => resolve(null));
    });
  });
  request.flushHeaders();
  const accepted = await Promise.race([ready.then(() => true), response.then(() => false)]);
  assert.ok(accepted, "The service must accept the request headers before shutdown.");
  return { response, finish: () => request.end(data), abort: () => request.destroy() };
}

async function stoppedListening(origin) {
  const { hostname, port } = new URL(origin);
  assert.equal(hostname, "127.0.0.1");
  const limit = Date.now() + 6000;
  while (Date.now() < limit) {
    const socket = net.connect(Number(port), hostname);
    try {
      await once(socket, "connect");
    } catch (err) {
      if (err.code === "ECONNREFUSED") return;
      // Closing the listener can reset a pending handshake. Only a new
      // attempt that gets refused confirms the listener has stopped.
      if (err.code !== "ECONNRESET" || err.syscall !== "connect") throw err;
    } finally {
      socket.destroy();
    }
    await delay(30);
  }
  assert.fail("The listener did not confirm refusal before the shutdown deadline.");
}

test("shutdown probe requires a fresh refusal after a connect reset", async (t) => {
  const origin = "http://127.0.0.1:12345";
  const reset = { code: "ECONNRESET", syscall: "connect" };
  const refused = { code: "ECONNREFUSED", syscall: "connect" };
  const attempts = [reset, refused];
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(net, "connect", () => {
    const socket = new net.Socket();
    const failure = attempts.shift();
    assert.ok(failure, "Unexpected additional connection attempt");
    now += 2000;
    process.nextTick(() => socket.destroy(Object.assign(new Error(failure.code), failure)));
    return socket;
  });

  await stoppedListening(origin);
  assert.equal(attempts.length, 0, "A reset alone cannot confirm shutdown");
  attempts.push(reset, reset, reset);
  await assert.rejects(stoppedListening(origin), /did not confirm refusal/);
  assert.equal(attempts.length, 0, "Repeated resets must respect the original six-second limit");
  attempts.push({ ...reset, syscall: "read" });
  await assert.rejects(stoppedListening(origin), { code: "ECONNRESET", syscall: "read" });
});

for (const runtime of ["node", "go"])
  test(
    runtime + " drains an accepted write before stopping and reports a missed deadline",
    {
      skip:
        process.env.KP_OPERATIONS_LIVE !== "1" ||
        (runtime === "go" && !process.env.KIMEPOP_GUI_TEST_GO) ||
        process.platform === "win32",
      timeout: 390000,
    },
    async (t) => {
      const { request, server, design, env } = await service(t, runtime);
      const origin = server.origin();
      const accepted = await startWrite(origin, env);
      t.after(accepted.abort);
      const stop = server.stop();
      assert.equal(server.origin(), null);
      assert.equal(server.status().status, "Stopping");
      await stoppedListening(origin);
      accepted.finish();
      const result = await accepted.response;
      assert.equal(result?.code, 201, "The accepted request must finish.");
      const { claimId } = JSON.parse(result.body).data;
      assert.ok(claimId);
      assert.equal(await stop, true, "A successful drain must be confirmed.");
      assert.equal(server.status().status, "Stopped");
      await server.start(design, "test", new AbortController().signal, []);
      const record = await request("writer", "GET", "/" + claimId, undefined, ["claim:read"]);
      assert.equal(record.code, 200);
      assert.equal(record.data.evidence, "in flight");
      const stalled = await startWrite(server.origin(), env);
      t.after(stalled.abort);
      const first = server.stop();
      const second = server.stop();
      assert.deepEqual(
        await Promise.all([first, second]),
        [false, false],
        "A timed-out shutdown must never report success.",
      );
      assert.equal(await stalled.response, null);
      assert.equal(server.status().status, "Stopped");
    },
  );

test(
  "managed shutdown reports a failed disconnect without exposing driver errors",
  {
    skip: process.env.KP_OPERATIONS_LIVE !== "1" || process.platform === "win32",
    timeout: 120000,
  },
  async (t) => {
    const { root, server, design } = await service(t, "node");
    await server.stop();
    fs.appendFileSync(
      path.join(root, "src/db.js"),
      '\nmodule.exports.disconnectDatabase=async()=>{ throw Error("synthetic-driver-error") };\n',
    );
    await server.start(design, "test", new AbortController().signal, []);
    assert.equal(await server.stop(), false);
    assert.equal(server.status().status, "Stopped");
    assert.equal(JSON.stringify(server.status()).includes("synthetic-driver-error"), false);
  },
);
