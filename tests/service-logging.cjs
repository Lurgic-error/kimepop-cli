// Use the dependencies of a fresh SQLite service on NODE_PATH.
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function service(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "kp-logging-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const cwd = path.join(parent, "catalog");
  const env = {
    PATH: process.env.PATH,
    NODE_PATH: process.env.NODE_PATH,
    SystemRoot: process.env.SystemRoot,
    NODE_ENV: "test",
  };
  const cli = (...args) =>
    execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
      cwd: args[0] === "new" ? parent : cwd,
      env,
      encoding: "utf8",
      stdio: "pipe",
    });
  cli("new", "catalog", "--db", "sqlite");
  return { cwd, env, cli };
}

const program = String.raw`
const { createLogger } = require("./src/core/logging/logger");
const { handleControllerError } = require("./src/core/builders/errors/controllerError");
const { ValidationError } = require("./src/core/builders/errors/types");
const log = createLogger({ level:"info" });
const marker = "private-log-fixture";
const context = { correlationId:"correlation-one", nested:[{
  authorization:marker, "x-api-key":marker, access_token:marker, user:{passwordHash:marker, email:marker},
  actor:{fullName:marker}, fileContent:marker, bankAccount:marker, nationalId:marker,
  req:{headers:{cookie:marker},body:{form:marker}},DATABASE_URL:marker,
  safe:0, flag:false, raw:Buffer.from(marker),
}]};
const bound=log.child({password:marker,tenant:"one"}).child({profile:{refreshToken:marker}});
if (bound.setBindings) bound.setBindings({ scope: { refresh_token: marker, tenantId: "two" } });
let evaluated = false;
const detail = {
  get computed() { evaluated = true; return marker; },
  toJSON() { evaluated = true; return marker; },
  hotPath: false, footprint: 0, rootProject: "catalog", mfaOTP: marker, otpCode: marker,
  TOTP: marker, hotpCounter: marker, recoveryCode: marker, requestBody: marker,
};
detail.loop = detail;
context.detail = detail;
context.sparse = [];
context.sparse[1024] = marker;
bound.info(context,"Request recorded");
if (evaluated) throw Error("Logged context must not execute a getter or serializer");
bound.warn("Retry scheduled",{correlationId:"correlation-two", delay:0,secret:marker});
bound.error({err:new Error(marker),reason:marker,correlationId:"correlation-three"},"Driver failed");
handleControllerError(new Error(marker),{log:bound,correlationId:"correlation-four"});
handleControllerError(new ValidationError(marker),{log:bound,correlationId:"correlation-five"});
log.debug("Skipped at info");
createLogger({level:"silent"}).error("Silent");
if(context.nested[0].user.email!==marker) throw Error("Changed original object");
`;

function verify({ cwd, env }, fallback) {
  const args = fallback ? ["--no-global-search-paths"] : [];
  const out = spawnSync(process.execPath, [...args, "-e", program], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(out.status, 0, "The generated logger should run");
  const raw = out.stdout + out.stderr;
  assert.ok(
    !raw.includes("private-log-fixture") &&
      !raw.includes(Buffer.from("private-log-fixture").toString("base64")),
    "A private marker reached a log sink",
  );
  const rows = raw
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert.equal(rows.length, 5);
  for (const row of rows) {
    assert.equal(typeof row.level, fallback ? "string" : "number");
    assert.equal(row.tenant, "one");
  }
  const first = rows.find((row) => row.correlationId === "correlation-one");
  assert.equal(first.nested[0].flag, false);
  assert.equal(first.nested[0].safe, 0);
  assert.equal(first.nested[0].raw, "[redacted]");
  assert.equal(first.nested[0].user.passwordHash, "[redacted]");
  assert.equal(first.profile.refreshToken, "[redacted]");
  if (!fallback) assert.deepEqual(first.scope, { refresh_token: "[redacted]", tenantId: "two" });
  assert.equal(first.detail.hotPath, false);
  assert.equal(first.detail.footprint, 0);
  assert.equal(first.detail.rootProject, "catalog");
  for (const key of ["computed", "loop", "mfaOTP", "otpCode", "TOTP", "hotpCounter", "recoveryCode", "requestBody"])
    assert.equal(first.detail[key], "[redacted]");
  assert.equal(first.sparse, "[redacted]");
  const second = rows.find((row) => row.correlationId === "correlation-two");
  assert.equal(second.msg, "Retry scheduled");
  assert.equal(second.delay, 0);
  assert.equal(rows.find((row) => row.correlationId === "correlation-five").code, "VALIDATION_ERROR");
}
for (const fallback of [true, false]) {
  test(
    (fallback ? "fallback" : "Pino") +
      " preserves correlation and redacts nested private data on new and upgraded services",
    (t) => {
      const app = service(t);
      verify(app, fallback);
      const file = path.join(app.cwd, "src/core/logging/logger.js");
      const authored = path.join(app.cwd, "src/index.js");
      const source = fs.readFileSync(authored, "utf8") + "\n// application extension\n";
      fs.writeFileSync(authored, source);
      fs.writeFileSync(file, "// older generated logging utility\n");
      assert.match(app.cli("upgrade", "--dry-run"), /src\/core\/logging\/logger\.js/);
      assert.match(fs.readFileSync(file, "utf8"), /older generated/);
      app.cli("upgrade", "--allow-dirty");
      assert.equal(fs.readFileSync(authored, "utf8"), source);
      verify(app, fallback);
    },
  );
}
