// OTLP/HTTP on a dedicated client. Never export paths, payloads, actor
// details, query values or arbitrary request headers.
const { randomBytes } = require("node:crypto");
const https = require("node:https");
const { traceContext } = require("../service-links/transport");

const contexts = new WeakMap();
const attr = (key, stringValue) => ({ key, value: { stringValue } });
const invalid = () => new Error("Invalid telemetry configuration");

function traceMonitor(env) {
  const service = env.OTEL_SERVICE_NAME;
  const origin = env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const percent = env.TELEMETRY_PERCENT ?? "10";
  const enabled = env.KIMEPOP_TELEMETRY === "true";
  if (
    enabled &&
    (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(service || "") || !/^(100|[1-9]?[0-9])$/.test(percent))
  )
    throw invalid();
  if (!enabled || !origin) return { start() {}, flush() {}, pending: 0, dropped: 0 };
  let endpoint, ca;
  try {
    if (!/^https:\/\/[^\s\\/?#@]+$/.test(origin)) throw invalid();
    endpoint = new URL("/v1/traces", origin);
    if (env.OTEL_EXPORTER_OTLP_CERTIFICATE) {
      ca = require("node:fs").readFileSync(env.OTEL_EXPORTER_OTLP_CERTIFICATE);
      new (require("node:crypto").X509Certificate)(ca);
    }
  } catch {
    throw invalid();
  }
  let batch = [],
    dropped = 0,
    sending;
  function start(req, res, id) {
    const header = req.headers?.traceparent;
    const { traceId, parentSpanId } = traceContext(header);
    contexts.set(req, traceId);
    if (
      !Number(percent) ||
      (parentSpanId
        ? !(parseInt(header.slice(-2), 16) & 1)
        : randomBytes(1)[0] * 100 >= Number(percent) * 256)
    )
      return;
    const startTime = BigInt(Date.now()) * 1000000n;
    const tick = process.hrtime.bigint();
    function finish() {
      res.off("close", finish);
      res.off("finish", finish);
      if (batch.length >= 256) {
        dropped++;
        return;
      }
      batch.push({
        traceId,
        spanId: randomBytes(8).toString("hex"),
        ...(parentSpanId ? { parentSpanId } : {}),
        name: "request",
        kind: 2,
        startTimeUnixNano: String(startTime),
        endTimeUnixNano: String(startTime + process.hrtime.bigint() - tick),
        attributes: [attr("operation.kind", "http"), attr("correlation.id", id)],
        status: { code: res.statusCode >= 500 || !res.writableFinished ? 2 : 1 },
      });
    }
    res.once("finish", finish);
    res.once("close", finish);
  }
  function flush() {
    if (sending || !batch.length) return sending;
    const spans = batch;
    batch = [];
    sending = new Promise((resolve, reject) => {
      const request = https.request(
        endpoint,
        {
          method: "POST",
          ca,
          rejectUnauthorized: true,
          signal: AbortSignal.timeout(5000),
          headers: { "content-type": "application/json" },
        },
        (response) => {
          let body = "";
          response.on("error", reject);
          response.setEncoding("utf8");
          response.on("data", (data) => {
            body += data;
            if (body.length > 8192) response.destroy(new Error("Oversize collector response"));
          });
          response.on("end", () => {
            try {
              const ack = JSON.parse(body);
              if (
                response.statusCode !== 200 ||
                !ack ||
                typeof ack !== "object" ||
                Array.isArray(ack) ||
                Number(ack.partialSuccess?.rejectedSpans ?? 0) !== 0
              )
                return reject();
              resolve();
            } catch {
              reject();
            }
          });
        },
      );
      request.on("error", reject);
      request.end(
        JSON.stringify({
          resourceSpans: [
            {
              resource: { attributes: [attr("service.name", service)] },
              scopeSpans: [{ scope: { name: "kimepop" }, spans }],
            },
          ],
        }),
      );
    })
      .catch(() => {
        dropped += spans.length;
      })
      .finally(() => {
        sending = undefined;
      });
    return sending;
  }
  setInterval(flush, 1000).unref();
  return {
    start,
    flush,
    get dropped() {
      return dropped;
    },
    get pending() {
      return batch.length;
    },
  };
}
module.exports = { traceMonitor, requestTrace: (req) => contexts.get(req) };
