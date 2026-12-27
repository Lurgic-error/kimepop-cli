// Checks a development checkout with disposable local services. For the
// three network databases use scripts/verify-gui-live.sh separately.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
function suites(dir) {
  return fs
    .readdirSync(path.join(root, dir))
    .filter((name) => name.endsWith(".cjs") && !name.includes("fixture"))
    .map((name) => dir + "/" + name)
    .sort();
}
function groups() {
  return {
    host: suites("tests"),
    browser: suites("tests/browser"),
    examples: ["scripts/gui-live/iam-designs.cjs", "scripts/gui-live/existing-workspace.cjs"],
    accessibility: ["scripts/gui-live/accessibility.cjs"],
  };
}

function testEnvironment(source, work) {
  // Explicit list so ordinary project variables, release targets and test
  // database overrides cannot leak into the generated applications.
  const keys = [
    "PATH",
    "HOME",
    "TMPDIR",
    "TEMP",
    "TMP",
    "LANG",
    "LC_ALL",
    "TZ",
    "USER",
    "LOGNAME",
    "SystemRoot",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "PATHEXT",
    "ComSpec",
    "GOMAXPROCS",
    "GOPATH",
    "GOCACHE",
    "GOMODCACHE",
    "GOROOT",
    "GOTOOLCHAIN",
    "PLAYWRIGHT_BROWSERS_PATH",
    "DISPLAY",
    "XDG_CACHE_HOME",
    "XDG_RUNTIME_DIR",
  ];
  const env = Object.fromEntries(keys.filter((k) => source[k] != null).map((k) => [k, source[k]]));
  const go = path.join(work, process.platform === "win32" ? "kimepop-go.exe" : "kimepop-go");
  const evidence = source.KP_EVIDENCE && path.resolve(source.KP_EVIDENCE);
  return {
    ...env,
    NODE_PATH: [path.join(root, "node_modules"), source.NODE_PATH].filter(Boolean).join(path.delimiter),
    KIMEPOP_GO: go,
    KIMEPOP_GUI_TEST_GO: go,
    KIMEPOP_NODE_CLI: path.join(root, "bin/cli.js"),
    KIMEPOP_GUI_HOME: path.join(work, "state"),
    KP_OPERATIONS_LIVE: "1",
    KP_COMPARE_CLI: "1",
    ...(evidence && { KP_EVIDENCE: evidence, KP_DOMAIN_EVIDENCE: evidence }),
  };
}

function run(args) {
  const plan = groups();
  const names = args.length ? [...new Set(args)] : Object.keys(plan);
  if (names.some((name) => !Object.hasOwn(plan, name))) {
    console.error("Usage: npm run test:gui -- [" + Object.keys(plan).join("] [") + "]");
    return 2;
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "kp-gui-check-"));
  try {
    const env = testEnvironment(process.env, work);
    if (env.KP_EVIDENCE) fs.mkdirSync(env.KP_EVIDENCE, { recursive: true, mode: 0o700 });
    fs.mkdirSync(env.KIMEPOP_GUI_HOME, { mode: 0o700 });
    function exec(cmd, args) {
      const result = spawnSync(cmd, args, { cwd: root, env, stdio: "inherit" });
      if (result.error) throw result.error;
      return result.status ?? 1;
    }
    const prerequisites = [
      "node:sqlite",
      "playwright",
      "better-sqlite3",
      "knex",
      "otpauth",
      "@simplewebauthn/server",
      "swagger-jsdoc",
      "jest",
    ];
    if (names.includes("host")) prerequisites.push("s3rver", "pino");
    if (names.includes("accessibility")) prerequisites.push("axe-core");
    const missing = prerequisites.filter((p) => {
      try {
        require.resolve(p);
        return false;
      } catch {
        return true;
      }
    });
    if (names.includes("host") || names.includes("browser")) {
      const { oidcDependencies } = require("../templates/core/iam/oidcProfile");
      for (const [name, version] of Object.entries(oidcDependencies)) {
        try {
          if (require(name + "/package.json").version === version) continue;
        } catch {
          // An older GUI test kit may have no external identity dependencies.
        }
        missing.push(name + "@" + version);
      }
    }
    if (missing.length) {
      console.error("Missing GUI test dependencies. See docs/GUI.md. " + missing.join(", "));
      return 2;
    }
    const built = exec("go", ["build", "-o", env.KIMEPOP_GO, "./cmd/kimepop-go"]);
    if (built) return built;
    let failed = 0;
    for (const name of names) {
      console.log("Running GUI " + name + " checks");
      const code = exec(process.execPath, ["--test", "--test-concurrency=1", ...plan[name]]);
      if (code) failed = code;
    }
    return failed;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { groups, testEnvironment };
if (require.main === module) process.exitCode = run(process.argv.slice(2));
