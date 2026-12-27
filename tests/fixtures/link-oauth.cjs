// Local test issuer for the generated client-credentials transport. All client
// registrations and signed service identities are synthetic and process-local.
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const https = require("node:https");

module.exports = async function issuer(t, dir) {
  const ca = join(dir, "issuer.crt"),
    key = join(dir, "issuer.key");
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
      ca,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "pipe" },
  );
  const clients = new Map(),
    seen = new Set();
  const server = https.createServer({ cert: readFileSync(ca), key: readFileSync(key) }, async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const params = new URLSearchParams(raw);
    if (req.url === "/redirect") return res.writeHead(307, {location: "/token"}).end();
    if (req.url === "/busy") return res.writeHead(503).end();
    if (req.url === "/bad") return res.writeHead(200).end(JSON.stringify({access_token: 123, token_type: "Bearer"}));
    const client = clients.get(req.headers.authorization);
    if (
      !client ||
      req.url !== "/token" ||
      req.method !== "POST" ||
      params.size !== 2 ||
      params.get("grant_type") !== "client_credentials" ||
      params.get("scope") !== client.permission ||
      req.headers["content-type"] !== "application/x-www-form-urlencoded"
    ) {
      res.writeHead(401).end();
      return;
    }
    seen.add(client.prefix);
    res
      .writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
      .end(JSON.stringify({ access_token: client.token, token_type: "Bearer", expires_in: 60 }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return {
    issued: (prefix) => seen.has(prefix),
    register(env, prefix, permission) {
      const id = randomBytes(10).toString("hex"),
        secret = randomBytes(32).toString("hex");
      clients.set("Basic " + Buffer.from(id + ":" + secret).toString("base64"), {
        prefix,
        permission,
        token: env[prefix + "_TOKEN"],
      });
      delete env[prefix + "_TOKEN"];
      env[prefix + "_TOKEN_URL"] = "https://127.0.0.1:" + server.address().port + "/token";
      env[prefix + "_TOKEN_CA_FILE"] = ca;
      env[prefix + "_CLIENT_ID"] = id;
      env[prefix + "_CLIENT_SECRET"] = secret;
    },
  };
};
