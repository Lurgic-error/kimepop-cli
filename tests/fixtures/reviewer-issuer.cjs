// Disposable authority for synthetic workflow HTTP/browser fixtures. The
// separate live IAM cases exercise Kimepop's generated issuer and roles.
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const jwt = require("jsonwebtoken");

async function reviewerIssuer(t, env) {
  const sessions = new Map();
  const issuer = "urn:local:review:" + randomUUID();
  const audience = "urn:local:claims:" + randomUUID();
  const server = http.createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "GET" || req.url !== "/api/v1/auth/me") return res.writeHead(404).end();
    try {
      const token = /^Bearer ([a-zA-Z0-9_.-]+)$/.exec(req.headers.authorization)?.[1];
      const claims = jwt.verify(token, env.JWT_SECRET, { algorithms: ["HS256"], issuer, audience });
      const live = sessions.get(claims.sid);
      if (!live || claims.kpSession !== true || claims.userId !== live.user.userId)
        return res.writeHead(401).end();
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ success: true, data: live }));
    } catch {
      return res.writeHead(401).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    sessions.clear();
    await new Promise(resolve => server.close(resolve));
  });
  Object.assign(env, {
    KIMEPOP_IAM_ORIGIN: "http://127.0.0.1:" + server.address().port,
    JWT_ISSUER: issuer, JWT_AUDIENCE: audience, TENANT_ID: "review", SERVICE_PURPOSE: "claims",
  });
  return (userId, permissions, scope = {}) => {
    const sid = randomUUID();
    const user = { ...scope, userId };
    sessions.set(sid, { user, permissions: [...permissions] });
    return jwt.sign({
      ...user, permissions, sid, kpSession: true, kpTenant: env.TENANT_ID, kpPurpose: env.SERVICE_PURPOSE,
    }, env.JWT_SECRET, { issuer, audience, expiresIn: "5m" });
  };
}

module.exports = { reviewerIssuer };
