// Run read-only Go commands with a trusted executable and just the checked
// declarations. Never stage application code, user credentials or role data.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { UserError } = require("../utils/project");
const limit = 8 << 20;
const smaller = () => new UserError("Use the Go CLI for more than 512 modules or 8 MiB of declarations.");
const seed = "internal/modules/roles/seed/roles.json";

function contained(root, file) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}

function executable(root, [program]) {
  const name = process.platform === "win32" ? "kimepop-go.exe" : "kimepop-go";
  const candidates = path.isAbsolute(program)
    ? [program]
    : program === "kimepop-go"
      ? (process.env.PATH || "")
          .split(path.delimiter)
          .filter((p) => path.isAbsolute(p))
          .map((p) => path.join(p, name))
      : [];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const full = fs.realpathSync(candidate);
    if (contained(root, candidate) || contained(root, full) || !fs.statSync(full).isFile()) break;
    return full;
  }
  throw new UserError("Set up the trusted Go CLI outside this service and reopen the project.");
}

function stage(cwd, files, sources) {
  let remaining = limit;
  const write = (name, data) => {
    if (!data || (remaining -= data.length) < 0) throw smaller();
    const file = path.join(cwd, name);
    fs.mkdirSync(path.dirname(file), { mode: 0o700, recursive: true });
    fs.writeFileSync(file, data, { flag: "wx", mode: 0o600 });
  };
  write("kimepop.json", files.get("kimepop.json")?.data);
  if (sources.size > 512) throw smaller();
  for (const [key, { rel, spec }] of sources) {
    // IAM directories are plural, for example users/user.spec.json.
    if (
      !/^[a-z][a-z0-9]*(?:\/[a-z][a-z0-9]*)*$/i.test(key) ||
      !/^[a-z][a-z0-9]*$/i.test(spec.name) ||
      rel !== "internal/modules/" + key + "/" + spec.name + ".spec.json" ||
      spec.imports?.length ||
      spec.overrides?.length
    )
      throw new UserError("Use the Go CLI for custom spec paths, imports or extensions.");
    write(rel, files.get(rel).data);
  }
  // These commands only check the seed's presence to include IAM routes.
  // No roles or account details are copied to the staging service.
  if (files.has(seed)) write(seed, Buffer.from("[]"));
}

// Typed contracts must run in an empty folder, without any project files.
async function withPrivateGo({ root, cli, signal }, run) {
  const binary = executable(root, cli);
  const base = fs.realpathSync(os.tmpdir());
  if (contained(root, base)) throw new UserError("Choose a private temporary folder outside this project.");
  const cwd = fs.mkdtempSync(path.join(base, "kp-declarations-"));
  try {
    const options = {
      cwd,
      signal,
      maxBuffer: 1 << 20,
      windowsHide: true,
      killSignal: "SIGKILL",
      env: {
        HOME: cwd,
        TMPDIR: cwd,
        TEMP: cwd,
        TMP: cwd,
        GOMAXPROCS: "1",
        GOWORK: "off",
        GOPROXY: "off",
        ...(process.platform === "win32" && { SystemRoot: process.env.SystemRoot }),
      },
    };
    return await run(binary, options);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = function withGoDeclarations(context, run) {
  return withPrivateGo(context, (binary, options) => {
    stage(options.cwd, context.files, context.sources);
    return run(binary, options);
  });
};
module.exports.withPrivateGo = withPrivateGo;
module.exports.executable = executable;
