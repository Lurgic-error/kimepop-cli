const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { execFileSync } = require("node:child_process");

const packages = path.resolve(__dirname, "../node_modules");
const env = {
  KIMEPOP_TENANT_MODE: "isolated",
  TENANT_ID: "east-2",
  SERVICE_PURPOSE: "product_api",
  AUTH_MODE: "jwt",
  JWT_SECRET: randomBytes(48).toString("hex"),
  JWT_ISSUER: "issuer",
  JWT_AUDIENCE: "catalog",
};

test("isolated mode rejects malformed deployment and conflicting or missing tenant claims", () => {
  const { isolatedClaims, scopeMatches } = require("../templates/core/iam/tenantScope");
  const expected = { tenant: "east-2", purpose: "product_api" };
  const configured = isolatedClaims(env);
  assert.deepEqual(configured, expected);
  assert.equal(isolatedClaims({ TENANT_ID: "east-2" }), null);
  for (const key of Object.keys(env))
    for (const value of ["", undefined]) {
      const changed = { ...env, [key]: value };
      if (key === "KIMEPOP_TENANT_MODE" && value === undefined) continue;
      assert.throws(() => isolatedClaims(changed), /tenant/i);
    }
  for (const altered of [
    { TENANT_ID: "east.2" },
    { SERVICE_PURPOSE: "1" },
    { AUTH_MODE: "dev" },
    { KIMEPOP_API_KEYS: "{}" },
    { KIMEPOP_TENANT_MODE: "schema" },
    { JWT_SECRET: "short" },
    { JWT_AUDIENCE: "  " },
  ]) {
    assert.throws(() => isolatedClaims({ ...env, ...altered }), /tenant/i);
  }
  assert.throws(() => isolatedClaims(env, ["userId", "tenantId"]), /tenant/i);
  assert.ok(scopeMatches(expected, configured));
  for (const key of [
    "tenant",
    "purpose",
    "tenantId",
    "tenant_id",
    "servicePurpose",
    "service_purpose",
    "kpTenant",
    "kpPurpose",
  ]) {
    for (const value of [null, ["east-2"], "foreign"])
      assert.equal(scopeMatches({ ...expected, [key]: value }, configured), false);
  }
  assert.equal(scopeMatches({ kpTenant: "east-2", kpPurpose: "product_api" }, configured), false);
});

test("new and upgraded Node consumers require exact issuer, audience, tenant and purpose before authorizing a request", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-isolated-node-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "isolated");
  const run = (...args) =>
    execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
      cwd: fs.existsSync(root) ? root : dir,
      env: { ...process.env, NODE_PATH: packages, ...env },
      stdio: "pipe",
      encoding: "utf8",
    });
  run("new", "isolated", "--db", "sqlite");
  const script = String.raw`
    const {signAccessToken,verifyAccessToken}=require("./src/core/iam/tokens");
    const {authenticate}=require("./src/middleware/authenticate");
    const jwt=require("jsonwebtoken");
    const assert=require("node:assert/strict");
    const {JWT_SECRET:secret,JWT_ISSUER:issuer,JWT_AUDIENCE:audience}=process.env;
    const expected={tenant:"east-2",purpose:"product_api"};
    const actor={userId:"employee",permissions:["ticket:read"]};
    const token=signAccessToken(actor,{secret,issuer,audience});
    const payload=verifyAccessToken(token,{secret,issuer,audience});
    assert.equal(payload.tenant,expected.tenant);
    assert.equal(payload.purpose,expected.purpose);
    assert.throws(()=>signAccessToken({...actor,tenant:"foreign"},{secret,issuer,audience}));
    const status=token=>{
      let result;
      const req={get:()=>"Bearer "+token};
      authenticate(req,{status:(s)=>{result=s;return {json:()=>null};}},()=>{result=200;});
      return result;
    };
    assert.equal(status(token),200);
    for(const altered of [{userId:""},{userId:undefined},{userId:["other"]},{tenant:"other"},{purpose:"other"},{tenant:undefined},{purpose:undefined},{kpTenant:"other"},{servicePurpose:"wrong"}])
      assert.equal(status(jwt.sign({...actor,...expected,...altered},secret,{issuer,audience,expiresIn:60})),401);
    assert.equal(status(jwt.sign({...actor,...expected},secret,{issuer,audience})),401);
    assert.equal(status(jwt.sign({...actor,...expected},secret,{issuer,audience:"mismatch",expiresIn:60})),401);
  `;
  const verify = (extra = {}) =>
    execFileSync(process.execPath, ["-e", script], {
      cwd: root,
      stdio: "pipe",
      env: {
        ...process.env,
        NODE_PATH: packages,
        ...env,
        LOG_LEVEL: "silent",
        DATABASE_URL: path.join(dir, "state.db"),
        ...extra,
      },
    });
  verify();
  for (const bad of [{ AUTH_MODE: "dev" }, { SERVICE_PURPOSE: "" }, { TENANT_ID: "foreign value" }])
    assert.throws(() => verify(bad));
  fs.unlinkSync(path.join(root, "src/core/iam/tenantScope.js"));
  run("upgrade-iam");
  verify();
});

test("isolated services never import a project .env for either MongoDB or SQL", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-explicit-scope-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const database of ["mongodb", "sqlite"]) {
    const name = "scoped-" + database;
    const root = path.join(dir, name);
    const run = (...args) =>
      execFileSync(process.execPath, [require.resolve("../bin/cli"), ...args], {
        cwd: fs.existsSync(root) ? root : dir,
        stdio: "pipe",
        encoding: "utf8",
      });
    run("new", name, "--db", database);
    const key = database === "mongodb" ? "MONGO_URI" : "DATABASE_URL";
    const explicit = database === "mongodb" ? "mongodb://127.0.0.1:1/owned" : "./owned.db";
    const local = path.join(root, ".env");
    fs.writeFileSync(local, "KIMEPOP_TENANT_SENTINEL=shared\nPORT=4321\n" + key + "=local\n");
    const inspect = (extra = {}) => {
      const environment = {
        ...process.env,
        NODE_PATH: packages,
        ...env,
        NODE_ENV: "test",
        [key]: explicit,
        ...extra,
      };
      delete environment.KIMEPOP_TENANT_SENTINEL;
      delete environment.PORT;
      const output = execFileSync(
        process.execPath,
        [
          "-e",
          `
        const {config}=require("./src/config");
        process.stdout.write(JSON.stringify([process.env.KIMEPOP_TENANT_SENTINEL,config.app.port,config.database.uri]));
      `,
        ],
        { cwd: root, env: environment, stdio: "pipe", encoding: "utf8" },
      );
      return JSON.parse(output);
    };
    assert.deepEqual(inspect(), [null, 3000, explicit]);
    assert.throws(() => inspect({ [key]: undefined }));
    assert.deepEqual(inspect({ KIMEPOP_TENANT_MODE: undefined }), ["shared", 4321, explicit]);
    const file = path.join(root, "src/config/index.js"),
      source = fs.readFileSync(file, "utf8");
    const old = source.replace(
      'jwtSecret: process.env.OIDC_DISCOVERY === "true" ? undefined : isProduction',
      'jwtSecret: isProduction',
    ).replace(
      /\/\/ Load \.env[\s\S]*?(?=function required\()/,
      '// Load .env before anything reads process.env. Everything else in the\n// codebase reads from the frozen object below, never process.env directly\n// (CLAUDE.md §20).\nrequire("dotenv").config({ path: path.join(__dirname, "..", "..", ".env") });\n\n',
    );
    assert.notEqual(old, source);
    fs.writeFileSync(file, old);
    run("upgrade-iam");
    assert.deepEqual(inspect(), [null, 3000, explicit]);
    fs.appendFileSync(local, "KIMEPOP_TENANT_MODE=isolated\n");
    assert.throws(() => inspect({ KIMEPOP_TENANT_MODE: undefined }));
  }
});
