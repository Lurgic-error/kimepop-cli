// One local node:test observation. Receipts never confer a historical verdict.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");

function classify(type, { skip, todo, details }) {
  if (skip) return "skipped";
  if (todo) return "todo";
  if (type === "test:pass") return "passed";
  const error = details.error;
  switch (error?.failureType) {
    case "hookFailed":
      return "setup";
    case "testTimeoutFailure":
      return "timeout";
    case "cancelledByParent":
    case "testAborted":
      return "cancelled";
    case "testCodeFailure":
      if (error.cause?.code === "ERR_ASSERTION") return "assertion";
  }
  return "error";
}

// The same file serves as the worker's reporter. Never forward stdout, stderr,
// error messages, assertion values, skip reasons or names discovered at runtime.
module.exports = async function* report(events) {
  const { KP_CAPTURE_SUITE: suite, KP_CAPTURE_TITLE: title } = process.env;
  let outcome = "missing",
    line = null,
    count = 0,
    setup = false,
    summary;
  for await (const { type, data } of events) {
    if (type === "test:summary" && data.file && path.resolve(data.file) === suite) {
      summary = data.counts;
    }
    if (type !== "test:pass" && type !== "test:fail") continue;
    if (data.nesting !== 0 || data.details.type === "suite") continue;
    if (data.name !== title || !data.file || path.resolve(data.file) !== suite) {
      if (type === "test:fail") setup = true;
      continue;
    }
    count++;
    line = data.line;
    outcome = classify(type, data);
  }
  if (count > 1) outcome = "duplicate";
  else if (setup) outcome = "setup";
  // With no matches Node may emit a passing test named after the whole file.
  else if (summary?.tests === 0 || (!summary && title === path.relative(process.cwd(), suite))) {
    outcome = "missing";
    line = null;
  }
  // Some Node versions serialize an aborted signal as an untyped Error.
  else if (outcome === "error" && summary?.tests === 1 && summary.cancelled === 1) outcome = "cancelled";
  yield JSON.stringify({ outcome, line: count === 1 ? line : null });
};

function inputName(file) {
  return typeof file === "string" && file.split("/").every((s) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(s));
}

function fingerprint(file) {
  if (!inputName(file) || fs.realpathSync(file) !== path.resolve(file) || !fs.statSync(file).isFile())
    throw Error("Invalid input");
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function privateFolder(folder) {
  const info = fs.lstatSync(folder);
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077)))
    throw Error("Invalid folder");
  return fs.realpathSync(folder);
}

function observe(suite, title) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-behavior-"));
  try {
    const pattern = title.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    const worker = spawnSync(
      process.execPath,
      [
        "--test",
        "--test-concurrency=1",
        "--test-reporter=" + __filename,
        "--test-name-pattern=^" + pattern + "$",
        suite,
      ],
      {
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          NODE_ENV: "test",
          HOME: temp,
          TMPDIR: temp,
          TEMP: temp,
          TMP: temp,
          KIMEPOP_GUI_HOME: path.join(temp, "state"),
          KP_CAPTURE_SUITE: path.resolve(suite),
          KP_CAPTURE_TITLE: title,
        },
      },
    );
    let outcome = "setup",
      line = null;
    if (!worker.error && worker.status !== null && worker.stdout) {
      let result;
      try {
        result = JSON.parse(worker.stdout);
      } catch {
        // An incomplete worker is inconclusive. Never retain its output.
        return { outcome, line, workerExit: worker.status };
      }
      if (
        [
          "setup",
          "passed",
          "assertion",
          "skipped",
          "todo",
          "timeout",
          "cancelled",
          "duplicate",
          "missing",
          "error",
        ].includes(result.outcome)
      )
        outcome = result.outcome;
      if (Number.isSafeInteger(result.line) && result.line > 0) line = result.line;
      if (!line && ["passed", "assertion"].includes(outcome)) outcome = "error";
      if (outcome === "passed" && worker.status !== 0) outcome = "setup";
      if (outcome === "assertion" && worker.status !== 1) outcome = "error";
    }
    return { outcome, line, workerExit: worker.status };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

function capture([folder, suite, title, ...sources]) {
  if (
    !folder ||
    !/^(tests|scripts)\/.+\.(?:cjs|js|mjs)$/.test(suite) ||
    !title ||
    title.trim() !== title ||
    /[\x00-\x1f\x7f]/.test(title) ||
    !sources.length ||
    new Set([suite, ...sources]).size !== sources.length + 1
  )
    throw Error("Invalid arguments");
  const inputs = Object.fromEntries([suite, ...sources.sort()].map((file) => [file, fingerprint(file)]));
  fs.mkdirSync(folder, { mode: 0o700, recursive: true });
  const dest = privateFolder(folder);
  const started = new Date().toISOString();
  const result = observe(suite, title);
  try {
    if (Object.keys(inputs).some((file) => fingerprint(file) !== inputs[file])) result.outcome = "changed";
  } catch {
    result.outcome = "changed";
  }
  const receipt = randomUUID() + ".json";
  const finished = new Date().toISOString();
  const record = { version: 1, started, finished, node: process.version, suite, title, inputs, ...result };
  if (privateFolder(folder) !== dest) throw Error("Output folder changed");
  fs.writeFileSync(path.join(dest, receipt), JSON.stringify(record, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
  console.log(JSON.stringify({ receipt, outcome: result.outcome }));
  return result.outcome === "passed" ? 0 : result.outcome === "assertion" ? 1 : 2;
}

// Compare only observations generated in a private working directory. Never
// infer a product defect or change the register from a pair of exit codes.
function receipt(directory, name) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.json$/.test(name))
    throw Error("Invalid receipt");
  const file = path.join(directory, name);
  const info = fs.lstatSync(file);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > 1048576 ||
    (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))
  )
    throw Error("Invalid receipt");
  const contents = fs.readFileSync(file, "utf8");
  const data = JSON.parse(contents);
  const { version, started, finished, suite, title, node, line, inputs } = data;
  if (
    version !== 1 ||
    new Date(started).toISOString() !== started ||
    new Date(finished).toISOString() !== finished ||
    finished < started ||
    !/^v\d+\.\d+\.\d+$/.test(node) ||
    !Number.isSafeInteger(line) ||
    line < 1 ||
    !/^(tests|scripts)\/.+\.(?:cjs|js|mjs)$/.test(suite) ||
    typeof title !== "string" ||
    !title ||
    title.trim() !== title ||
    /[\x00-\x1f\x7f]/.test(title) ||
    !Object.hasOwn(inputs, suite) ||
    !Object.keys(inputs).every(
      (file) => inputName(file) && typeof inputs[file] === "string" && /^[a-f0-9]{64}$/.test(inputs[file]),
    )
  )
    throw Error("Invalid observation");
  return { data, digest: createHash("sha256").update(contents).digest("hex") };
}

function compare([folder, earlier, later, ...extra]) {
  if (extra.length) throw Error("Expected two receipts");
  const dir = privateFolder(folder);
  const first = receipt(dir, earlier);
  const second = receipt(dir, later);
  const a = first.data,
    b = second.data;
  const names = Object.keys(a.inputs);
  if (
    a.outcome !== "assertion" ||
    a.workerExit !== 1 ||
    b.outcome !== "passed" ||
    b.workerExit !== 0 ||
    a.started >= b.started ||
    a.finished > b.started ||
    a.suite !== b.suite ||
    a.node !== b.node ||
    a.title !== b.title ||
    a.line !== b.line ||
    a.inputs[a.suite] !== b.inputs[b.suite] ||
    names.length !== Object.keys(b.inputs).length ||
    names.some((s) => !Object.hasOwn(b.inputs, s))
  )
    throw Error("Incompatible observations");
  const changedInputs = names.filter((s) => a.inputs[s] !== b.inputs[s]).length;
  if (!changedInputs) throw Error("Unchanged inputs");
  console.log(
    JSON.stringify({ outcome: "review", changedInputs, earlier: first.digest, later: second.digest }),
  );
  return 0;
}

if (require.main === module) {
  const comparing = process.argv[2] === "--compare";
  try {
    process.exitCode = comparing ? compare(process.argv.slice(3)) : capture(process.argv.slice(2));
  } catch {
    console.error(
      comparing
        ? "No comparable pair. Check receipt files, attempt order, identical test and changed inputs."
        : "Capture unavailable. Use a private directory, test file, exact title and source files.",
    );
    process.exitCode = 2;
  }
}
