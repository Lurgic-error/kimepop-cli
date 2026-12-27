// Runs in a separate process. Its only service input is a loopback HTTPS
// port, public certificate, short-lived test grants and expected synthetic data.
// No database, signing key, application modules or user-supplied URL required.
"use strict";
const assert = require("node:assert/strict");
const https = require("node:https");
const { setTimeout: delay } = require("node:timers/promises");
const slots = 120,
  period = 500,
  clients = 4,
  midway = slots / 2;
const ms = (x) => Math.round(x * 1000) / 1000;

function score(trial) {
  assert.equal(trial.batches.length, slots);
  assert.ok(["TLSv1.2", "TLSv1.3"].includes(trial.tls));
  for (const field of [
    "untrustedRejected",
    "wrongHostRejected",
    "retiredRejected",
    "isolated",
    "readOnlyDenied",
  ])
    assert.equal(trial[field], true);
  assert.ok(trial.elapsed >= 60000 && trial.elapsed <= 65000);
  let previous = 0,
    recoveryMs;
  const all = [];
  for (const [i, batch] of trial.batches.entries()) {
    assert.equal(batch.length, clients + 2);
    const [start, replica, ...times] = batch;
    assert.equal(replica, i < midway ? 1 : 2);
    assert.ok(
      Number.isFinite(start) &&
        start >= period * i - 2 &&
        start < period * i + 2000 &&
        start >= previous - 0.01,
    );
    assert.ok(times.every((x) => Number.isFinite(x) && x > 0 && x <= 3000));
    if (i === midway) {
      assert.ok(
        Number.isFinite(trial.faultAt) &&
          Number.isFinite(trial.exitAt) &&
          trial.faultAt >= previous - 0.01 &&
          trial.faultAt <= trial.exitAt &&
          trial.exitAt <= start,
      );
      recoveryMs = ms(start + Math.max(...times) - trial.faultAt);
      assert.ok(recoveryMs > 0 && recoveryMs <= 2000);
    }
    previous = start + Math.max(...times);
    all.push(...times);
  }
  assert.ok(previous <= trial.elapsed + 0.01);
  all.sort((a, b) => a - b);
  const p95ms = all[Math.ceil(0.95 * all.length) - 1];
  assert.ok(p95ms <= 500);
  return {
    requests: all.length,
    seconds: ms(trial.elapsed / 1000),
    readsPerSecond: ms((1000 * all.length) / trial.elapsed),
    p95ms,
    maxMs: all.at(-1),
    recoveryMs,
  };
}

function verifyFailover(report) {
  require("./qualify-deployment.cjs").verify(report);
  assert.equal(report.failover.version, 1);
  for (const key of [
    "probe",
    "runner",
    "goCLI",
    "fixtures",
    "pgDump",
    "pgRestore",
    "postgres",
    "node",
    "openssl",
  ])
    assert.match(report.failover[key], /^[a-f0-9]{64}$/);
  assert.equal(report.failover.parallelProfiles, 4);
  let elapsed = 0;
  for (const service of report.services) {
    const { observations, metrics, backup, beforeRestore, standby, killed, cutovers, onlineVersion } =
      service.drill;
    assert.deepEqual(score(observations), metrics);
    assert.match(backup, /^[a-f0-9]{64}$/);
    assert.equal(beforeRestore, backup);
    assert.equal(standby, service.candidate);
    assert.equal(killed, true);
    assert.equal(cutovers, 1);
    assert.equal(onlineVersion, 2);
    elapsed = Math.max(elapsed, observations.elapsed);
  }
  assert.ok(Date.parse(report.finished) - Date.parse(report.started) >= elapsed);
}

async function observe({ port, cert, owner, reader, other, retired, expected }) {
  assert.ok(Number.isInteger(port) && port > 1023 && port <= 65535);
  const values = new Map(expected);
  assert.equal(values.size, 40);
  const get = (token, method = "GET", options = {}) =>
    new Promise((resolve, reject) => {
      const started = performance.now();
      const req = https.request(
        {
          hostname: "127.0.0.1",
          port,
          method,
          path: "/api/v1/claims?limit=50",
          agent: false,
          ca: cert,
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
          signal: AbortSignal.timeout(3500),
          headers: {
            "content-type": "application/json",
            ...(token ? { authorization: "Bearer " + token } : {}),
          },
          ...options,
        },
        (res) => {
          if (!res.socket.authorized) return reject(Error("unverified TLS"));
          const protocol = res.socket.getProtocol();
          let body = "";
          res.setEncoding("utf8");
          res.on("error", reject);
          res.on("data", (c) => {
            body += c;
            if (body.length > 1024 * 1024) res.destroy(Error("unexpected response size"));
          });
          res.on("end", () => {
            try {
              const { meta, data } = JSON.parse(body);
              resolve({
                meta,
                data,
                status: res.statusCode,
                replica: Number(res.headers["x-qualification-replica"]),
                protocol,
                latency: ms(performance.now() - started),
              });
            } catch {
              reject(Error("unexpected response"));
            }
          });
        },
      );
      req.on("error", reject);
      req.end(method === "POST" ? JSON.stringify({ quantity: 190 }) : undefined);
    });
  await assert.rejects(get(null, "GET", { ca: [] }), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
  await assert.rejects(get(null, "GET", { servername: "mismatch.invalid" }), {
    code: "ERR_TLS_CERT_ALTNAME_INVALID",
  });
  async function checkAccess(replica) {
    const limited = await get(other);
    assert.equal(limited.replica, replica);
    assert.equal(limited.status, 200);
    assert.equal(limited.meta.total, 0);
    assert.deepEqual(limited.data, []);
    assert.equal((await get(reader, "POST")).status, 403);
    assert.equal((await get(retired)).status, 401);
    return limited.protocol;
  }
  const tls = await checkAccess(1);
  const state = { tls, untrustedRejected: true, wrongHostRejected: true, batches: [] };
  const start = performance.now(),
    now = () => ms(performance.now() - start);
  async function until(target) {
    while (target > now()) await delay(Math.max(1, Math.ceil(target - now())));
  }
  for (let i = 0; i < slots; i++) {
    if (i === midway) {
      state.faultAt = now();
      const exited = new Promise((resolve, reject) =>
        process.once("message", (msg) => (msg === "stopped" ? resolve() : reject(Error("control")))),
      );
      process.send("cut");
      await exited;
      state.exitAt = now();
    }
    await until(i * period);
    const elapsed = now();
    const responses = await Promise.all(Array.from({ length: clients }, () => get(owner)));
    for (const r of responses) {
      assert.equal(r.status, 200);
      assert.equal(r.protocol, tls);
      assert.equal(r.replica, i < midway ? 1 : 2);
      assert.equal(r.meta.total, 40);
      assert.equal(r.data.length, 40);
      assert.deepEqual(new Map(r.data.map((row) => [row.claimId, [row.quantity, row.version]])), values);
    }
    state.batches.push([elapsed, responses[0].replica, ...responses.map((r) => r.latency)]);
  }
  await until(period * slots);
  state.elapsed = now();
  assert.equal(await checkAccess(2), tls);
  Object.assign(state, { isolated: true, retiredRejected: true, readOnlyDenied: true });
  return { observations: state, metrics: score(state) };
}
module.exports = { score, verifyFailover };
if (require.main === module) {
  if (!process.send) throw Error("Start with qualify-deployment.cjs --failover.");
  process.once("message", (input) =>
    observe(input).then(
      (result) => process.send({ result }, () => process.disconnect()),
      (err) => {
        const line = err.stack?.match(/qualification-probe\.cjs:(\d+)/)?.[1] || "unknown";
        process.send({ failure: line }, () => process.disconnect());
      },
    ),
  );
}
