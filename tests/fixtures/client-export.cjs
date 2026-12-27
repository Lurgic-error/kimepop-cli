// A fresh Go service, an independent CLI reference and a developer-owned
// destination. Only the CLI reference is allowed to acquire generated files.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { testEnvironment } = require("../../scripts/verify-gui.cjs");

const go = process.env.KIMEPOP_GUI_TEST_GO || process.env.KIMEPOP_GO;
function fixture(t, iam = false, runtime = "go") {
  const previous = process.env;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp client ")));
  const root = path.join(dir, "supply");
  const reference = path.join(dir, "reference");
  const cleanup = [];
  const env = testEnvironment(previous, dir);
  if (previous.CFFIXED_USER_HOME) env.CFFIXED_USER_HOME = previous.CFFIXED_USER_HOME;
  process.env = {
    ...env,
    KIMEPOP_GO: go,
    KIMEPOP_GUI_TEST_GO: go,
    NODE_ENV: "test",
    APP_ENV: "development",
    AUTH_MODE: "jwt",
    JWT_SECRET: randomBytes(32).toString("hex"),
    LOG_LEVEL: "silent",
    DATABASE_URL: path.join(dir, "synthetic.db"),
    DB_DRIVER: "sqlite",
    GOPROXY: "off",
  };
  t.after(async () => {
    try {
      for (const close of cleanup.reverse()) await close();
    } finally {
      process.env = previous;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  function run(cwd, ...args) {
    execFileSync(go, args, { cwd, stdio: "pipe", timeout: 45000 });
  }
  if (runtime === "node") {
    const node = (...args) =>
      execFileSync(process.execPath, [require.resolve("../../bin/cli"), ...args], {
        cwd: args[0] === "new" ? dir : root,
        timeout: 45000,
        stdio: "pipe",
        encoding: "utf8",
      });
    node("new", "supply", "--db", "sqlite");
    node("m", "ticket", "-f", "title:string!");
    node("g");
    return { dir, root, file: path.join(root, "src/modules/ticket/ticket.spec.js"), env, run, node, cleanup };
  }
  run(dir, "new", "supply", "--db", "sqlite");
  run(root, "m", "ticket", "-f", "title:string!");
  const file = path.join(root, "internal/modules/ticket/ticket.spec.json");
  const spec = JSON.parse(fs.readFileSync(file));
  Object.assign(spec.fields, {
    sealedMemo: { type: "secret" },
    staffMemo: { type: "string", internal: true },
    entryCode: { type: "string", inputOnly: true },
    reviewed: { type: "boolean" },
    conditionMemo: { type: "string", visibleWhen: { reviewed: true } },
    reviewMemo: {
      type: "string",
      classification: "restricted",
      readPermission: "ticket:readPrivate",
      writePermission: "ticket:writePrivate",
      description: "outside-client-contract",
    },
  });
  fs.writeFileSync(file, JSON.stringify(spec));
  run(root, "g");
  run(root, "m", "store", "-f", "name:string!");
  if (iam) run(root, "add-iam");
  function existing() {
    for (const output of ["sdk/client_gen.go", "sdk/local.js", "testing/k6.js", ".env.local"]) {
      const file = path.join(root, output);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "// local-file-do-not-export\n");
    }
  }
  function oracle() {
    fs.cpSync(root, reference, { recursive: true });
    for (const command of ["sdk", "testkit"]) run(reference, command);
  }
  function verify(bytes, kind) {
    const zipped = unzipSync(bytes);
    const names = Object.keys(zipped).sort();
    const sdk = kind === "sdk";
    const prefix = sdk ? "sdk" : "testing";
    const expected = fs
      .readdirSync(path.join(reference, prefix), { recursive: true, withFileTypes: true })
      .filter((item) => item.isFile())
      .map((item) =>
        path.relative(reference, path.join(item.parentPath, item.name)).split(path.sep).join("/"),
      )
      .filter(
        (name) =>
          sdk ||
          name.startsWith("testing/bruno/") ||
          ["testing/postman.json", "testing/k6.js"].includes(name),
      )
      .sort();
    assert.deepEqual(names, expected);
    for (const name of names) {
      const data = Buffer.from(zipped[name]);
      assert.ok(
        data.equals(fs.readFileSync(path.join(reference, name))),
        name + " must match the actual CLI",
      );
      assert.equal(data.includes(process.env.JWT_SECRET), false);
      assert.doesNotMatch(
        data.toString(),
        /sealedMemo|entryCode|staffMemo|reviewMemo|conditionMemo|outside-client-contract|local-file-do-not-export/,
      );
    }
    const text = (name) => Buffer.from(zipped[name]).toString();
    const content = text(sdk ? "sdk/ui.json" : "testing/postman.json");
    assert.match(content, /ticket:read/);
    assert.match(content, /store:read/);
    if (sdk) {
      assert.match(text("sdk/client.ts"), /"title":string/);
      assert.match(text("sdk/client_gen.go"), /CallFindTicket/);
    } else assert.match(text("testing/bruno/findTicket.bru"), /\/tickets\/\{\{ticketId\}\}/);
    return names.length;
  }
  return { dir, root, file, env, run, existing, oracle, verify, cleanup };
}

module.exports = { go, fixture };
