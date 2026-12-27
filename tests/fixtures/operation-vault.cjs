// Test-only HTTPS provider. Always bind a fresh loopback port and generate
// fresh credentials in this fixture's private temporary directory.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");

module.exports = async function vault(t, temp, stateDir, before) {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const providerFile = path.join(stateDir, "file-storage.json");
  const Server = require("s3rver");
  const aws = require("s3rver/lib/models/account");
  const accessKeyId = randomBytes(12).toString("hex");
  const secretAccessKey = randomBytes(24).toString("hex");
  aws.DUMMY_ACCOUNT.createKeyPair(accessKeyId, secretAccessKey);
  t.after(() => aws.DUMMY_ACCOUNT.revokeAccessKey(accessKeyId));
  const cert = path.join(temp, "cert.pem"),
    key = path.join(temp, "key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "pipe" },
  );
  const bucket = "test-objects",
    directory = path.join(temp, "objects");
  const server = new Server({
    port: 0,
    address: "127.0.0.1",
    silent: true,
    directory,
    cert: fs.readFileSync(cert),
    key: fs.readFileSync(key),
    configureBuckets: [{ name: bucket }],
  });
  // Optional timing barrier. Signature checks and the provider's storage
  // adapter still handle every request.
  if (before)
    server.middleware.unshift(async (ctx, next) => {
      await before(ctx.method);
      return next();
    });
  const result = await server.run();
  t.after(() => server.close());
  const profile = {
    id: "primary",
    label: "Test vault",
    bucket,
    region: "us-east-1",
    prefix: "only/demo",
    endpoint: "https://127.0.0.1:" + result.port,
    accessKeyId,
    secretAccessKey,
    ca: fs.readFileSync(cert, "utf8"),
    minDays: 1,
  };
  const provision = (overrides = {}) =>
    fs.writeFileSync(providerFile, JSON.stringify({ profiles: [{ ...profile, ...overrides }] }), {
      mode: 0o600,
    });
  provision();
  const requests = [];
  let loseReply = false;
  server.httpServer.prependListener("request", (req, res) => {
    requests.push({
      method: req.method,
      key: req.url,
      signed: req.headers.authorization?.startsWith("AWS4-HMAC-SHA256 "),
      conditional: req.headers["if-none-match"],
    });
    if (loseReply && req.method === "PUT") {
      loseReply = false;
      res.end = () => res.destroy();
    }
  });
  const unknown = () => {
    loseReply = true;
  };
  return { providerFile, profile, provision, requests, directory, unknown };
};
