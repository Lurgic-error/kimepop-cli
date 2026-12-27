const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  https = require("node:https");
const { createHash, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { writeJSON } = require("../gui/settings");
test(
  "receipt locking requires a matching private destination, independent approval and verified HEAD",
  { skip: !process.env.KIMEPOP_GUI_TEST_GO },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-archive-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const log = require("../gui/activity")(root, root);
    log.append({ id: randomUUID(), description: "PATCH /fixture", state: "complete" });
    const archive = require("../gui/receipt-archive")(root, log);
    assert.equal(archive.review(), null);
    const key = root + "/tls.key",
      cert = root + "/tls.pem";
    execFileSync(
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
      { stdio: "pipe" },
    );
    let writes = 0,
      stored,
      failCheck = true;
    const until = new Date(Date.now() + 86400000).toISOString().replace(/\.\d+Z$/, "Z");
    const server = https.createServer(
      { key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
      async (req, res) => {
        if (req.method === "PUT") {
          writes++;
          const chunks = [];
          for await (const c of req) chunks.push(c);
          stored = Buffer.concat(chunks);
          assert.equal(req.headers["if-none-match"], "*");
          assert.equal(req.headers["x-amz-object-lock-mode"], "COMPLIANCE");
        } else if (failCheck) {
          res.writeHead(503);
          return res.end();
        }
        res.writeHead(200, {
          "x-amz-version-id": "v1",
          "content-length": req.method === "HEAD" ? stored.length : 0,
          "x-amz-object-lock-mode": "COMPLIANCE",
          "x-amz-object-lock-retain-until-date": until,
          "x-amz-checksum-sha256": createHash("sha256").update(stored).digest("base64"),
          "x-amz-server-side-encryption": "aws:kms",
          "x-amz-server-side-encryption-aws-kms-key-id": "fixture",
        });
        res.end();
      },
    );
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const origin = "https://127.0.0.1:" + server.address().port;
    const config = {
      origin,
      until,
      kms: "fixture",
      put: origin + "/object?put=private",
      head: origin + "/object?head=private",
    };
    const local = path.join(root, "archive.json");
    const old = process.env.KIMEPOP_GO;
    const binary = path.join(root, "archive");
    execFileSync("go", ["build", "-o", binary, "./tests/fixtures/archive"], {
      cwd: path.resolve(__dirname, ".."),
      stdio: "pipe",
    });
    process.env.KIMEPOP_GO = binary;
    t.after(() => {
      if (old) process.env.KIMEPOP_GO = old;
      else delete process.env.KIMEPOP_GO;
    });
    writeJSON(local, { ...config, head: origin + "/different?head=private" });
    assert.throws(() => archive.review(), /destination/);
    writeJSON(local, config);
    const first = archive.review();
    assert.equal(first.count, 1);
    assert.doesNotMatch(JSON.stringify(first), /private|fixture/);
    await assert.rejects(archive.submit({ approval: first.approval }), /Confirm/);
    log.append({ id: randomUUID(), description: "GET /fixture", state: "complete" });
    await assert.rejects(archive.submit({ confirmed: true, approval: first.approval }), /changed/);
    const input = { confirmed: true, approval: archive.review().approval };
    const [one, two] = await Promise.allSettled([archive.submit(input), archive.submit(input)]);
    assert.equal(one.value.state, "unknown");
    assert.equal(two.status, "rejected");
    assert.equal(writes, 1);
    assert.equal(stored.toString(), fs.readFileSync(root + "/console-activity.ndjson", "utf8"));
    log.append({ id: randomUUID(), description: "GET /later", state: "complete" });
    const reopened = require("../gui/receipt-archive")(root, log);
    assert.equal(reopened.review().state, "unknown");
    failCheck = false;
    const result = await reopened.verify(input);
    assert.equal(result.state, "verified");
    assert.equal(result.version, "v1");
    assert.equal(result.count, 2);
    assert.equal(writes, 1);
    await assert.rejects(reopened.submit(input), /submitted/);
    assert.equal(writes, 1);
  },
);
