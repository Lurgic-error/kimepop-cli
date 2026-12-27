const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const { execFileSync } = require("node:child_process");
const https = require("node:https");
const { createHash } = require("node:crypto");
const jwt = require("jsonwebtoken");

const actor = "deadline-" + createHash("sha256").update("claim").digest("hex") + "-v1";
const grants = ["claim:expire", "claim:changeStatus"];
const issue = (env, change = {}) => jwt.sign({
  userId: actor, principalType: "service", permissions: grants, ...change,
}, env.JWT_SECRET, { expiresIn: "5m" });

// Stand in for the operator's private HTTPS termination on loopback. The real
// generated app must verify every request. Never persist any session/header.
async function gateway(t, dir, server, env) {
  const ca = path.join(dir, "test-service.pem"), key = path.join(dir, "test-service.key");
  execFileSync("openssl", ["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
    "-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1",
    "-keyout",key,"-out",ca], { stdio:"pipe" });
  const settings = { KIMEPOP_EXPIRY_CA: ca, KIMEPOP_EXPIRY_TOKEN: issue(env) };
  const pathPrefix = "/api/v1/claims";
  const received = [];
  let intercept = send => send();
  const errors = [];
  const tls = https.createServer({ key:fs.readFileSync(key), cert:fs.readFileSync(ca) }, async (req,res) => {
    try {
      let raw = "";
      for await (const part of req) raw += part;
      const command = JSON.parse(raw);
      if (req.method !== "PATCH" || req.socket.getProtocol() !== "TLSv1.3" ||
          !/^\/api\/v1\/claims\/[\w-]+\/status$/.test(req.url) ||
          typeof req.headers["x-kimepop-expiry"] !== "string" ||
          req.headers.authorization !== "Bearer " + settings.KIMEPOP_EXPIRY_TOKEN ||
          Object.keys(command).sort().join() !== "reason,status,version" ||
          command.status !== "expired" || !Number.isSafeInteger(command.version) ||
          command.reason !== "Scheduled expiry") throw Error("Unexpected expiry command");
      received.push({ revision: command.version });
      const send = async ({ identity, proof, body } = {}) => {
        const r = await fetch(server.origin() + req.url, {
          method: "PATCH", headers: {
            authorization: identity ? "Bearer " + issue(env,identity) : req.headers.authorization,
            "x-kimepop-expiry": proof ?? req.headers["x-kimepop-expiry"], "content-type":"application/json",
          }, body: body ? JSON.stringify({...command,...body}) : raw,
        });
        await r.arrayBuffer();
        return r.status;
      };
      const code = await intercept(send);
      if (!code) req.socket.destroy();
      else res.writeHead(code).end();
    } catch (error) {
      errors.push(error);
      res.writeHead(500).end();
    }
  });
  tls.listen(0, "127.0.0.1");
  await once(tls, "listening");
  t.after(async () => {
    await new Promise(resolve => tls.close(resolve));
    for (const file of [key,ca]) fs.rmSync(file, { force: true });
  });
  settings.KIMEPOP_EXPIRY_URL = "https://127.0.0.1:" + tls.address().port + pathPrefix;
  return { settings, intercept(cb) { intercept = cb; }, received, errors };
}

function setup(m) {
  m.statuses = ["open", "expired"];
  m.fields = m.fields.slice(0, 1);
  m.behavior = {
    transitions: { open: ["expired"], expired: [] },
    workflowPolicy: { version: 1, guards: [
      { from: "open", to: "expired", permission: "claim:expire", afterMinutes: 5, withinMinutes: 60 },
    ] },
    schedule: { version: 1, first: "2026-01-01T00:00:00Z", minutes: 0, attempts: 1, expireFrom: "open" },
  };
}
module.exports = { gateway, setup, actor, grants, issue };
