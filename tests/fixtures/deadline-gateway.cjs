// Local, disposable HTTPS provider. Never contact a configured operator gateway.
const fs = require("node:fs");
const path = require("node:path");
const { createHmac, randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const https = require("node:https");

async function gateway(t, dir) {
  const certificate = path.join(dir, "fixture-notice.pem");
  const key = path.join(dir, "fixture-notice.key");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
    "-keyout", key, "-out", certificate], { stdio: "pipe" });
  const outbound = randomBytes(48).toString("hex");
  const inbound = randomBytes(48).toString("hex");
  const accepted = new Map(), messages = [];
  let loseNext = false, failures = 0;
  const tls = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(certificate) }, async (req, res) => {
    try {
      let raw = "";
      for await (const part of req) raw += part;
      const notice = JSON.parse(raw);
      const stamp = req.headers["x-kimepop-time"];
      const signature = createHmac("sha256", outbound).update("kimepop-webhook-v1\ndeadline\n" + stamp + "\n" + raw).digest("hex");
      if (req.headers["x-kimepop-signature"] !== signature || req.headers["x-kimepop-key"] !== "deadline" ||
          !Number.isSafeInteger(Number(stamp)) || Math.abs(Date.now() / 1000 - Number(stamp)) > 300 ||
          notice.id !== req.headers["idempotency-key"] || !/^[a-f0-9]{64}$/.test(notice.id) ||
          Object.keys(notice).sort().join() !== "channel,id,recipient,tenant,text,version" ||
          notice.tenant !== "workflow-checks" || notice.channel !== "webhook" || notice.version !== 1 ||
          req.method !== "POST" || req.url !== "/receive" || req.socket.getProtocol() !== "TLSv1.3") throw Error();
      messages.push(notice);
      if (!accepted.has(notice.id)) accepted.set(notice.id, "Notice-" + accepted.size);
      if (loseNext) {
        loseNext = false;
        req.socket.destroy();
        return;
      }
      res.writeHead(202, { "X-Receipt": accepted.get(notice.id) }).end();
    } catch {
      failures++;
      res.writeHead(400).end();
    }
  });
  tls.listen(0, "127.0.0.1");
  await once(tls, "listening");
  t.after(async () => {
    await new Promise(resolve => tls.close(resolve));
    for (const file of [certificate, key]) fs.rmSync(file, { force: true });
  });
  return {
    messages, accepted,
    loseResponse: () => { loseNext = true; },
    failures: () => failures,
    worker: {
      KIMEPOP_DEADLINE_KEY: outbound, KIMEPOP_DEADLINE_CA: certificate,
      KIMEPOP_DEADLINE_URL: "https://127.0.0.1:" + tls.address().port + "/receive",
    },
    delivery: { KIMEPOP_DELIVERY_KEY: inbound },
    proof(id) {
      const receipt = accepted.get(id);
      const signature = createHmac("sha256", inbound)
        .update("kimepop-delivered-v1\n" + id + "\n" + receipt).digest("hex");
      return { id, receipt, signature };
    },
  };
}
function notifyClaim(module) {
  Object.assign(module.behavior.workflowPolicy.guards[0], { withinMinutes: 30, escalation: "claims:escalate" });
  module.behavior.schedule = {
    first: "2024-01-01T00:00:00Z", version: 1, minutes: 0, attempts: 1,
    notification: { team: "intake", template: "follow-up", escalation: "review", after: 60 },
  };
}
module.exports = { gateway, notifyClaim };
