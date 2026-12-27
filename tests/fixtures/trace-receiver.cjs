// Synthetic TLS receiver. No machine trust store changes, no request bodies on disk.
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { execFileSync } = require("node:child_process");

module.exports = async function receiver(t, dir, services) {
  const cert = path.join(dir, "collector.crt");
  const key = path.join(dir, "collector.key");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "pipe" },
  );
  const spans = [];
  const sink = https.createServer(
    { cert: fs.readFileSync(cert), key: fs.readFileSync(key) },
    async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      assert.equal(req.method, "POST");
      assert.equal(req.headers.authorization, undefined);
      assert.ok(!/never-export|privateNote|Bearer |caf(?:é|\\u00e9)|authorization|sqlite|password/i.test(body));
      assert.ok(["/v1/traces", "/v1/logs"].includes(req.url));
      for (const batch of JSON.parse(body).resourceSpans || []) {
        const owner = batch.resource.attributes.find((a) => a.key === "service.name").value.stringValue;
        for (const group of batch.scopeSpans)
          for (const span of group.spans) {
            assert.match(span.traceId, /^[a-f0-9]{32}$/);
            assert.match(span.spanId, /^[a-f0-9]{16}$/);
            assert.ok(BigInt(span.endTimeUnixNano) >= BigInt(span.startTimeUnixNano));
            spans.push({ owner, ...span });
          }
      }
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    },
  );
  sink.listen(0, "127.0.0.1");
  await once(sink, "listening");
  t.after(() => {
    sink.close();
    sink.closeAllConnections();
  });
  for (const { name, env } of services)
    Object.assign(env, {
      KIMEPOP_TELEMETRY: "true",
      TELEMETRY_PERCENT: "100",
      OTEL_SERVICE_NAME: name,
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://127.0.0.1:" + sink.address().port,
      OTEL_EXPORTER_OTLP_CERTIFICATE: cert,
    });
  return spans;
};
