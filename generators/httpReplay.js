// Test only. Each case gets a new local server, signing key and SQLite file.
// The worker sees only this service's selected module. It does not load the
// operator's environment file, start service workers or use a deployment URL.
const fs = require("node:fs");
const path = require("node:path");
const setupError = "Could not start the private SQLite test. Check the service and its test dependencies.";

module.exports = function replay(settings, entry) {
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "kp-request-"));
  try {
    const folder = path.resolve(__dirname, "../..");
    const src = path.resolve(folder, "../..");
    if (path.dirname(folder) !== path.join(src, "modules")) throw Error(setupError);
    const files = [
      "app.js",
      "db.js",
      "config",
      "middleware",
      "core",
      "docs",
      "modules/index.js",
      "modules/" + path.basename(folder),
    ];
    for (const file of files) {
      fs.cpSync(path.join(src, file), path.join(temp, "src", file), {
        recursive: true,
        filter(name) {
          const info = fs.lstatSync(name);
          if (info.isSymbolicLink()) throw Error(setupError);
          if (info.isDirectory()) return !["node_modules", "tests", ".git"].includes(path.basename(name));
          return info.isFile() && !path.basename(name).startsWith(".") && /\.(?:m?js|json|css)$/.test(name);
        },
      });
    }
    fs.writeFileSync(
      path.join(temp, "package.json"),
      JSON.stringify({ private: true, kimepop: { database: "sqlite" } }),
    );
    const result = require("node:child_process").spawnSync(process.execPath, [__filename], {
      cwd: temp,
      timeout: 45000,
      env: {
        NODE_ENV: "test",
        AUTH_MODE: "jwt",
        LOG_LEVEL: "silent",
        NODE_PATH: [path.join(src, "../node_modules"), process.env.NODE_PATH]
          .filter(Boolean)
          .join(path.delimiter),
        KIMEPOP_REPLAY: "1",
        ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}),
      },
      input: JSON.stringify({ settings, entry }),
      // No service logs or user records cross the result pipe.
      stdio: ["pipe", "ignore", "ignore", "pipe"],
      maxBuffer: 65536,
    });
    if (result.status === 0 && result.output[3]?.length) return JSON.parse(result.output[3]);
  } catch {
    // Service diagnostics can contain request content or local paths.
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return { error: setupError };
};

async function exercise({ settings, entry }, report) {
  const here = require("node:module").createRequire(path.resolve("package.json"));
  const crypto = require("node:crypto");
  const key = crypto.randomBytes(48).toString("hex");
  const file = path.resolve(crypto.randomUUID() + ".db");
  process.env.JWT_SECRET = key;
  process.env.DATABASE_URL = file;
  const sql = here("./src/core/db/sql");
  const { createApp } = here("./src/app");
  const sqlite = here("better-sqlite3");
  const jwt = here("jsonwebtoken");
  let server, reader, id;
  try {
    await sql.connect({ driver: "sqlite", uri: file }, true);
    reader = sqlite(file, { readonly: true, fileMustExist: true });
    const record = reader.prepare(
      "SELECT json_extract(payload,'$.status') AS status FROM kp_documents " +
        "WHERE collection=? AND json_extract(payload,?)=? LIMIT 2",
    );
    server = createApp().listen(0, "127.0.0.1");
    await require("node:events").once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port + "/api/v1/" + encodeURIComponent(settings.path);
    async function request(actor, command, endpoint, body, code) {
      const headers = { "content-type": "application/json" };
      if (actor !== "anonymous") {
        if (!["creator", "reviewer", "unassigned"].includes(actor)) throw Error();
        const permissions =
          actor === "unassigned" && !settings.assigned
            ? [settings.name + ":read"]
            : [settings.name + ":*", "workflow:human"];
        if (settings.assigned && actor === "reviewer" && id) permissions.push(settings.name + ":assigned:" + id);
        headers.authorization = "Bearer " + jwt.sign({ userId: actor, permissions }, key, { expiresIn: "1m" });
      }
      report.error = "Local scenario request failed.";
      const result = await fetch(endpoint, {
        method: id ? "PATCH" : "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      report.calls.push({ operation: command, status: result.status });
      report.assertions++;
      if (result.status !== code) {
        report.mismatch = { command, expected: code, observed: result.status };
        report.error = "Expected HTTP " + code + ", observed " + result.status + ".";
        throw Error();
      }
      report.error = "Response shape mismatch.";
      const output = await result.json();
      if (output?.success !== code < 300) throw Error();
      report.assertions++;
      return output.data;
    }
    const created = await request("creator", "create", base, entry.facts, 201);
    report.error = "Missing created ID.";
    id = created?.[settings.id];
    if (typeof id !== "string" || !id) throw Error();
    report.assertions++;
    for (const [i, step] of entry.requests.entries()) {
      const label = "Step " + (i + 1) + ": ";
      report.error = label + "unknown command.";
      if (!Object.hasOwn(settings.routes, step.command)) throw Error();
      const endpoint =
        base + "/" + encodeURIComponent(id) + "/" + encodeURIComponent(settings.routes[step.command]);
      const output = await request(step.actor, step.command, endpoint, {}, step.code);
      if (step.code === 200) {
        report.error = label + "response identity or state mismatch.";
        if (output?.[settings.id] !== id || output.status !== step.status) throw Error();
        report.assertions++;
      }
      report.error = label + "stored status mismatch.";
      const matches = record.all(settings.name, "$." + settings.id, id);
      if (matches.length !== 1 || matches[0].status !== step.status) throw Error();
      report.assertions++;
    }
    delete report.error;
  } finally {
    server?.closeAllConnections();
    server?.close();
    reader?.close();
    await sql.disconnect();
  }
}

if (require.main === module && process.env.KIMEPOP_REPLAY === "1" && !fs.existsSync(".env")) {
  const report = { assertions: 0, calls: [], error: setupError };
  exercise(JSON.parse(fs.readFileSync(0, "utf8")), report)
    .catch(() => {
      report.error ||= setupError;
    })
    .finally(() => fs.writeFileSync(3, JSON.stringify(report)));
}
