// Only the selected command and validated service identifiers reach the CLI.
// Build and launch run on a private source copy. Child logs, settings and
// CLI approval digests are never forwarded to the browser.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual: equal } = require("node:util");
const { UserError } = require("../utils/project");
const { exact } = require("./enterprise-tenant-profile");
const { allowedName, fail, settings } = require("./go-workspace-profile");
const changed = () => fail("The selected workspace changed. Refresh it and review the command again.");
const supported = new Set(["create", "sync", "build", "verify", "up"]);
const modifies = (task) => task === "create" || task === "sync";
const compatible = () =>
  fail("Use a matching Go CLI with workspace reviews. Check the manifest, gateway and approved local files.");
const diagnostic = {
  create: "Check the new destination, contract paths, owners and module definitions.",
  sync: "Check the trusted baseline, local edits, contract versions and migration requirements before a new review.",
  build:
    "Check the Go service sources and local packages. Run workspace build locally for private diagnostics.",
  verify:
    "Check the gateway, packages, vet and race-enabled tests. Run workspace verify locally for private diagnostics.",
  up: "Check the local ports, database isolation, per-service settings and Go toolchain.",
};
function options(task, body) {
  if (!supported.has(task)) fail("Select an available workspace command.");
  const args = ["action", "task", "revision"];
  if (task === "up") args.push("services");
  if (task === "sync") {
    for (const kind of ["rename", "move"]) {
      if (!Object.hasOwn(body, kind)) continue;
      if (args.length !== 3 || typeof body[kind] !== "string") fail();
      const parts = body[kind].split("=");
      const source = parts[0].split("/");
      if (
        parts.length !== 2 ||
        !allowedName(parts[1]) ||
        !allowedName(source[0]) ||
        source.length !== (kind === "rename" ? 1 : 2) ||
        (kind === "move" && !/^[A-Za-z][a-zA-Z0-9_]*$/.test(source[1]))
      )
        fail("Choose one reviewed service rename or top-level module transfer.");
      args.push(kind);
    }
  }
  if (!exact(body, args)) fail("Choose only the workspace operation and its available options.");
}

function invoke(binding, args, launch) {
  const env = {
    GOENV: "off",
    GOTOOLCHAIN: "local",
    GOPROXY: "off",
    GONOPROXY: "none",
    GOVCS: "*:off",
    GOFLAGS: "-p=1",
    GOMAXPROCS: "2",
  };
  for (const name of ["HOME", "TMPDIR", "GOCACHE", "GOMODCACHE", "GOPATH"])
    if (process.env[name]) env[name] = process.env[name];
  env.PATH = (process.env.PATH || "")
    .split(path.delimiter)
    .filter(path.isAbsolute)
    .filter(
      (p) => ![binding.output, binding.source].some((root) => p === root || p.startsWith(root + path.sep)),
    )
    .join(path.delimiter);
  const processJob = spawn(binding.tool.file, ["workspace", ...args], {
    cwd: binding.locks,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let timer,
    force,
    live = false,
    stopping = false,
    invalid = false,
    output = "",
    errors = "";
  const up = !!launch;
  // Signal the launcher first. It owns graceful shutdown and reaping. The
  // isolated process group is used only if the command itself stalls.
  function stop() {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    processJob.kill("SIGTERM");
    force = setTimeout(() => {
      if (processJob.pid)
        try {
          process.kill(-processJob.pid, "SIGKILL");
        } catch {}
    }, 30000).unref();
  }
  const result = new Promise((resolve) => {
    timer = setTimeout(
      () => {
        invalid = true;
        stop();
      },
      up || args[0] === "verify" ? 300000 : 150000,
    ).unref();
    processJob.once("error", () => {
      invalid = true;
    });
    processJob.stderr.setEncoding("utf8").on("data", (chunk) => {
      if (errors.length < 4096) errors += chunk.slice(0, 4096);
    });
    processJob.stdout.setEncoding("utf8").on("data", (chunk) => {
      if (invalid) return;
      if (!up && ["build", "verify"].includes(args[0]) && !args.includes("--dry-run")) return;
      output += chunk;
      if (output.length > 16 << 20) {
        invalid = true;
        stop();
        return;
      }
      if (up && output.includes("\n") && !live && !stopping) {
        try {
          const event = JSON.parse(output);
          if (!equal(event, { state: "launched", services: launch.ports })) throw Error();
          launch.accept();
          live = true;
          clearTimeout(timer);
        } catch {
          invalid = true;
          stop();
        }
      }
    });
    processJob.once("close", (code, signal) => {
      clearTimeout(timer);
      clearTimeout(force);
      resolve({ code, signal, live, stopping, invalid, output, errors });
    });
  });
  return { result, stop };
}

function selection(binding, body, base = binding.output, envDir = binding.envDir) {
  switch (body.task) {
    case "create":
      return [binding.manifest, base];
    case "sync":
      return [
        "sync",
        binding.manifest,
        base,
        ...(body.rename ? ["--rename", body.rename] : body.move ? ["--move", body.move] : []),
      ];
    case "up":
      return ["up", base, "--env-dir", envDir, "--services", body.services.join(","), "--json"];
    case "build":
    case "verify":
      return [body.task, base];
    default:
      fail();
  }
}
const names = (items, kind) => items.filter((s) => !kind || s.runtime === kind).map((s) => s.name);
function generated(result, task, services) {
  const plan = JSON.parse(result.output);
  if (
    !exact(plan, ["operation", "services", "added", "removed", "risky", "files", "approval"]) ||
    plan.operation !== task ||
    typeof plan.risky !== "boolean" ||
    !/^[a-f0-9]{64}$/.test(plan.approval) ||
    !Array.isArray(plan.services) ||
    !plan.services.length ||
    !plan.services.every(
      (s) =>
        exact(s, ["name", "runtime", "database", "modules"]) &&
        allowedName(s.name) &&
        ["go", "external"].includes(s.runtime) &&
        ["", "sqlite", "postgres"].includes(s.database) &&
        Number.isSafeInteger(s.modules) &&
        s.modules >= 0,
    ) ||
    !Array.isArray(plan.files) ||
    !plan.files.every(
      (f) =>
        exact(f, ["name", "change"]) &&
        ["add", "remove", "update"].includes(f.change) &&
        typeof f.name === "string" &&
        /^[a-zA-Z0-9/_.-]+$/.test(f.name) &&
        !f.name.split("/").some((k) => !k || k === "." || k === ".."),
    )
  )
    compatible();
  const prior = names(services),
    targets = names(plan.services);
  if (
    new Set(targets).size !== targets.length ||
    !equal(
      plan.added,
      targets.filter((n) => !prior.includes(n)),
    ) ||
    !equal(
      plan.removed,
      prior.filter((n) => !targets.includes(n)),
    )
  )
    compatible();
  const { approval, operation, ...value } = plan;
  return { approval, value: { ...value, targets } };
}

async function preview(binding, current, body) {
  const { task } = body;
  options(task, body);
  if (body.revision !== current.revision) changed();
  if (current.installed === (task === "create"))
    fail("Choose a command available for the current workspace.");
  const targets = names(current.services, "go");
  if (!modifies(task) && !targets.length) fail("This workspace has no managed Go service.");
  const key = task === "up" ? settings(binding, current.services, body.services) : undefined;
  const args = [...selection(binding, body), "--dry-run", ...(modifies(task) ? ["--json"] : [])];
  const result = await invoke(binding, args).result;
  if (result.invalid || result.code !== 0) {
    if (/flag provided but not defined|unknown (flag|option)/i.test(result.output + result.errors))
      compatible();
    if (/increase contract version/i.test(result.errors))
      fail("Increase the changed contract version and update its consumers before reviewing again.");
    fail(diagnostic[task]);
  }
  try {
    if (modifies(task)) return generated(result, task, current.services);
    if (task === "up") {
      const plan = JSON.parse(result.output);
      if (
        plan.state !== "review" ||
        !Array.isArray(plan.services) ||
        !equal(names(plan.services), body.services) ||
        !plan.services.every(
          (s) => exact(s, ["name", "port"]) && Number.isInteger(s.port) && s.port >= 1024 && s.port <= 65535,
        )
      )
        compatible();
      return { key, value: { targets: body.services, ports: plan.services } };
    }
    const steps = task === "build" ? ["go build"] : ["go build", "go vet", "go test -race -count=1"];
    const suffix = targets.map((name) => " ./services/" + name + "/...").join("");
    if (result.output !== steps.map((k) => k + suffix + "\n").join("")) compatible();
    return { value: { steps, targets } };
  } catch (err) {
    if (err instanceof UserError) throw err;
    compatible();
  }
}

function run(binding, current, plan, work, accept) {
  const { body } = plan;
  const { task } = body;
  const staging = task === "up" ? path.join(work, "settings") : undefined;
  if (task === "up" && plan.key !== settings(binding, current.services, body.services, staging)) changed();
  const args = selection(binding, body, work ? path.join(work, "source") : binding.output, staging);
  if (modifies(task)) args.push("--approve", plan.approval);
  return invoke(binding, args, task === "up" ? { ports: plan.value.ports, accept } : null);
}

module.exports = { preview, run, options, changed, modifies, diagnostic };
