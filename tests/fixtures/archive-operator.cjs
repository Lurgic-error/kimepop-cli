// The real Go archive implementation talks only to a one-run HTTPS fixture.
// No presigned capabilities, user roots or cloud settings are inherited.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const https = require("node:https");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const sha = (value, format = "hex") => createHash("sha256").update(value).digest(format);

module.exports = async function archiveFixture(t) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-file-archive-")));
  const before = { ...process.env };
  t.after(() => {
    for (const key of ["KIMEPOP_GO", "KIMEPOP_GUI_HOME"]) {
      if (before[key] !== undefined) process.env[key] = before[key];
      else delete process.env[key];
    }
    fs.rmSync(temp, { force: true, recursive: true });
  });
  const build = (program, args, cwd) => execFileSync(program, args, { cwd, stdio: "pipe", timeout: 90000 });
  build(process.env.KIMEPOP_GO || "kimepop-go", ["new", "ledger", "--db", "sqlite"], temp);
  const root = path.join(temp, "ledger");
  const bin = path.join(temp, "observer");
  build("go", ["build", "-o", bin, "./tests/fixtures/archive"], path.resolve(__dirname, "../.."));
  process.env.KIMEPOP_GO = bin;
  process.env.KIMEPOP_GUI_HOME = path.join(temp, "home");
  const project = require("../../gui/project")(root, [bin]);
  const stateDir = project.console.directory();
  const key = path.join(temp, "tls.key"),
    cert = path.join(temp, "tls.pem");
  build(
    "openssl",
    [
      "req",
      "-x509",
      "-nodes",
      "-newkey",
      "rsa:2048",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-days",
      "1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    temp,
  );
  const seen = { puts: [], checks: 0, version: "file-v1", valid: true, headers: true };
  const server = https.createServer(
    { key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
    async (req, res) => {
      if (req.method === "PUT") {
        const parts = [];
        for await (const chunk of req) parts.push(chunk);
        const bytes = Buffer.concat(parts);
        seen.puts.push(bytes);
        const h = req.headers;
        seen.headers &&=
          req.url === "/audit/batch.bin?put=private" &&
          h["if-none-match"] === "*" &&
          h["x-amz-object-lock-mode"] === "COMPLIANCE" &&
          h["x-amz-object-lock-retain-until-date"] === profile.until &&
          h["x-amz-server-side-encryption"] === "aws:kms" &&
          h["x-amz-server-side-encryption-aws-kms-key-id"] === profile.kms &&
          h["x-amz-checksum-sha256"] === sha(bytes, "base64");
        await seen.waitPut;
        res.writeHead(200, { "x-amz-version-id": seen.version }).end();
        return;
      }
      seen.checks++;
      seen.headers &&=
        req.method === "HEAD" &&
        req.url.startsWith("/audit/batch.bin?head=") &&
        req.headers["x-amz-checksum-mode"] === "ENABLED";
      await seen.waitHead;
      const stored = seen.puts[0] || seen.independent;
      if (!seen.valid || !stored) return res.writeHead(503).end();
      res
        .writeHead(200, {
          "x-amz-version-id": seen.version,
          "content-length": stored.length,
          "x-amz-object-lock-mode": "COMPLIANCE",
          "x-amz-object-lock-retain-until-date": seen.until || profile.until,
          "x-amz-checksum-sha256": sha(stored, "base64"),
          "x-amz-server-side-encryption": "aws:kms",
          "x-amz-server-side-encryption-aws-kms-key-id": profile.kms,
        })
        .end();
    },
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = "https://127.0.0.1:" + server.address().port;
  const bytes = Buffer.from("Synthetic audit evidence\n" + "sample".repeat(20000));
  const profile = {
    project: "ledger",
    file: "quarterly-attestation.bin",
    sha256: sha(bytes),
    origin,
    until: new Date(Date.now() + 86400000).toISOString().replace(/\.\d+Z$/, "Z"),
    kms: "arn:aws:kms:us-east-1:000000000000:key/11111111-2222-3333-4444-555555555555",
    put: origin + "/audit/batch.bin?put=private",
    head: origin + "/audit/batch.bin?head=private",
  };
  const folder = path.join(stateDir, "archive-files");
  fs.mkdirSync(folder, { mode: 0o700 });
  const source = path.join(folder, profile.file);
  fs.writeFileSync(source, bytes, { mode: 0o600 });
  const config = path.join(stateDir, "archive-operator.json");
  const provision = (changes) =>
    fs.writeFileSync(config, JSON.stringify({ ...profile, ...changes }), { mode: 0o600 });
  const { revision } = project.read();
  const ctx = { root, stateDir, cli: [bin], read: project.read };
  return { temp, project, ctx, seen, profile, root, config, source, bytes, provision, revision, stateDir };
};
