// Run an explicitly chosen, trusted external benchmark executable with only
// synthetic inputs. The child has local process privileges. Never run downloads.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { spawn } = require("node:child_process");
const { randomBytes, createHash } = require("node:crypto");
const { once } = require("node:events");
const assert = require("node:assert/strict");

function fixtureInfo(line) {
  const { port, version, runtime, ...extra } = JSON.parse(line);
  assert.equal(Object.keys(extra).length, 0);
  assert.equal(runtime, "django");
  assert.ok(Number.isInteger(port) && port > 1023 && port <= 65535);
  assert.ok(typeof version === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version));
  return { port, version };
}
async function fixture(file, cleanup) {
  if (!path.isAbsolute(file) || !fs.lstatSync(file).isFile())
    throw Error("Select a local benchmark executable.");
  fs.accessSync(file, fs.constants.X_OK);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-reference-"));
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    DATABASE_URL: path.join(root, "reference.db"),
    JWT_SECRET: randomBytes(48).toString("hex"),
  };
  const sha256 = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  let active, url, version;
  const server = {
    origin: () => url,
    async start() {
      assert.ok(!active);
      const proc = spawn(file, [], { cwd: root, env, stdio: ["ignore", "pipe", "ignore"] });
      const exited = once(proc, "exit").catch(() => [1]);
      active = { proc, exited };
      let received = "";
      const timeout = setTimeout(() => proc.kill("SIGKILL"), 20000);
      try {
        for await (const chunk of proc.stdout) {
          received += chunk;
          if (received.length > 1024) throw Error("Unexpected fixture output.");
          if (received.includes("\n")) break;
        }
        const result = fixtureInfo(received);
        if (version) assert.equal(version, result.version);
        version = result.version;
        url = "http://127.0.0.1:" + result.port;
      } finally {
        clearTimeout(timeout);
      }
    },
    async stop() {
      if (!active) return true;
      const { proc, exited } = active;
      active = null;
      const signalled = proc.kill("SIGTERM");
      const timeout = setTimeout(() => proc.kill("SIGKILL"), 4000);
      try {
        const [code, signal] = await exited;
        return signalled && (code === 0 || signal === "SIGTERM");
      } finally {
        clearTimeout(timeout);
      }
    },
  };
  cleanup.unshift(async () => {
    await server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await server.start();
  async function request(userId, method, suffix = "", body, permissions = ["claim:*"]) {
    const jwt = require("jsonwebtoken").sign({ userId, permissions }, env.JWT_SECRET, { expiresIn: "2m" });
    const res = await fetch(url + "/api/v1/claims" + suffix, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: { "content-type": "application/json", authorization: "Bearer " + jwt },
      body: body ? JSON.stringify(body) : undefined,
    });
    const { data, meta } = await res.json();
    return { data, meta, code: res.status };
  }
  return {
    env,
    root,
    server,
    request,
    reference: { runtime: "django", version, source: "measured", sha256 },
  };
}
module.exports = { fixture, fixtureInfo };
