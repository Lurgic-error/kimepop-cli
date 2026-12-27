const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { randomUUID } = require("node:crypto");

test("trace export is opt-in, requires an HTTPS origin, and keeps request content private", async () => {
  const { traceMonitor } = require("../templates/core/logging/traceMonitor");
  const cfg = {
    KIMEPOP_TELEMETRY: "true",
    OTEL_SERVICE_NAME: "events",
    OTEL_EXPORTER_OTLP_ENDPOINT: "https://127.0.0.1:1",
  };
  for (const endpoint of [
    "http://localhost",
    "https://name@localhost",
    "https://localhost/private",
    "https://localhost?x",
    "https://localhost#f",
  ])
    assert.throws(() => traceMonitor({ ...cfg, OTEL_EXPORTER_OTLP_ENDPOINT: endpoint }));
  for (const invalid of [
    { OTEL_SERVICE_NAME: "bad name" },
    { TELEMETRY_PERCENT: "101" },
    { TELEMETRY_PERCENT: "-1" },
    { OTEL_EXPORTER_OTLP_CERTIFICATE: "/nonexistent-file" },
  ])
    assert.throws(() => traceMonitor({ ...cfg, ...invalid }));
  for (const options of [{}, { ...cfg, TELEMETRY_PERCENT: "0" }]) {
    const monitor = traceMonitor(options);
    const res = new EventEmitter();
    monitor.start({ headers: {} }, res, randomUUID());
    res.emit("finish");
    assert.equal(monitor.dropped, 0);
    assert.equal(monitor.pending, 0);
  }
  const monitor = traceMonitor({ ...cfg, TELEMETRY_PERCENT: "100" });
  for (let i = 0; i < 300; i++) {
    const res = new EventEmitter();
    monitor.start({ headers: { traceparent: "broken" } }, res, randomUUID());
    res.emit("finish");
    res.emit("close");
  }
  assert.equal(monitor.pending, 256);
  assert.equal(monitor.dropped, 44);
  await monitor.flush();
  assert.equal(monitor.pending, 0);
  assert.equal(monitor.dropped, 300);
});
