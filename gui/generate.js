const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { UserError } = require("../utils/project");
const archive = require("./generation-archive");

// The previous Go release cannot read a service batch. This exact failure
// is the only case where it is safe to fall back to individual commands.
const noBatch = Symbol("old Go CLI without build-service");

// A single data-only worker per service avoids ARG_MAX and N CLI restarts.
// The process must be closed before its staging directory is removed.
function invoke(runtime, cwd, args, signal, input) {
  signal.throwIfAborted();
  const go = runtime === "go";
  const command = go ? process.env.KIMEPOP_GO || "kimepop-go" : process.execPath;
  const argv = go ? args : [require.resolve("../bin/cli"), ...args];
  return new Promise((resolve, reject) => {
    const child = execFile(command, argv, { cwd, maxBuffer: 8 << 20 }, (error, stdout, stderr) => {
      signal.removeEventListener("abort", stop);
      if (signal.aborted) return reject(signal.reason);
      if (error) {
        if (go && input && stderr.trim() === 'kimepop-go: unknown command "build-service" (see --help)')
          return resolve(noBatch);
        if (error.code === "ENOENT" && go)
          return reject(new UserError("Install kimepop-go on PATH or set KIMEPOP_GO to its executable."));
        // Worker errors may include private host paths. Only controlled
        // service names from the validated plan may reach the operator.
        return reject(new UserError("Could not generate " + (input?.name || path.basename(cwd)) +
          ". Check the installed CLI version, names, field types, references and statuses."));
      }
      resolve(stdout);
    });
    function stop() { child.kill(); }
    signal.addEventListener("abort", stop, { once: true });
    child.stdin.on("error", () => {}); // A refused plan closes stdin early.
    child.stdin.end(input ? JSON.stringify(input) : undefined);
  });
}

async function grantsFor(service, dir, run) {
  const values = new Set();
  const { consumerReviewGrants } = require("./web/domain.mjs");
  for (const m of service.modules)
    for (const grant of consumerReviewGrants(m.behavior?.workflowPolicy)) values.add(grant);
  if (service.runtime === "go") {
    for (const { permission } of JSON.parse(await run(["routes"])))
      if (permission && !permission.includes("*")) values.add(permission);
  } else {
    for (const m of service.modules) {
      const text = await fs.readFile(path.join(dir, "src/modules", m.name, "_generated/permissions.js"), "utf8");
      for (const match of text.matchAll(/:\s*"([\w.-]+(?::[\w.-]+)+)"/g)) values.add(match[1]);
    }
  }
  return [...values].sort();
}

async function parallel(list, count, signal, visit) {
  const stop = new AbortController();
  const work = AbortSignal.any([signal, stop.signal]);
  let cursor = 0;
  async function worker() {
    try {
      while (!work.aborted && cursor < list.length) await visit(list[cursor++], work);
    } catch (error) {
      stop.abort(error);
    }
  }
  await Promise.all(Array.from({ length: Math.min(count, list.length) }, worker));
  work.throwIfAborted();
}

module.exports = async function generate(d, signal, consumerGrants, collectService, progress, cache) {
  const { servicePlans, firstServicePort, commands, moduleNaming } = await import("./web/design.mjs");
  let plans;
  try {
    plans = servicePlans(d);
  } catch (e) {
    throw new UserError(e.message);
  }
  const total = plans.length;
  const services = plans.map(({ name, runtime, database, iam, modules }, i) => ({
    name, runtime, database, port: firstServicePort + i,
    identity: iam === "embedded", owns: modules.map((m) => m.name),
  }));
  let completed = 0, reused = 0;
  const report = (stage, service) => progress?.({ stage, completed, total, reused, ...(service ? { service } : {}) });
  report("generating");
  signal.throwIfAborted();
  const overlay = Object.create(null);
  function include(name, value) {
    const key = d.name + "/" + name;
    if (Object.hasOwn(overlay, key)) throw new UserError("Output path conflict.");
    overlay[key] = value;
  }
  if (total > 1) {
    include("services.json", Buffer.from(JSON.stringify({ services }, null, 2) + "\n"));
    include("README.md", await fs.readFile(path.join(__dirname, "web", "SERVICES.md")));
  }
  if (Object.hasOwn(d, "architecture")) {
    const { architectureFiles, validatePlannedLinks } = require("./architecture");
    const ownerIdentities=validatePlannedLinks(services, d);
    for (const [name, data] of Object.entries(architectureFiles(services, d.architecture, {ownerIdentities}))) include(name, data);
  }
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kimepop-"));
  try {
    const budget = await archive.limits(tmp, plans);
    const versions = new Map();
    if (!collectService) {
      for (const runtime of new Set(plans.map((p) => p.runtime)))
        versions.set(runtime, await archive.generationVersion(runtime, signal));
    }
    const packets = new Array(total), pending = new Map();
    const permissions = new Set(consumerGrants);
    const collect = Boolean(consumerGrants || (total > 1 && services.some((s) => s.identity)));
    const indexes = services.map((_, index) => index);
    async function build(i, work) {
      const { name, runtime, database, enterprise, modules } = plans[i];
      const issuer = services[i].identity;
      const grants = collect && issuer ? [...permissions].sort() : null;
      const input = {
        name, runtime, database, enterprise,
        modules: modules.map(({ name, singular, plural, fields, domain, statuses, options, behavior, files }) => ({
          name, singular, plural, fields, domain, statuses, options, behavior, files,
        })),
      };
      const prefix = total === 1 ? d.name + "/" : d.name + "/services/" + name + "/";
      const version = versions.get(runtime);
      const key = cache && version && createHash("sha256")
        .update(JSON.stringify([version, input, prefix, issuer, collect, grants])).digest("hex");
      let result = key && cache.get(key);
      if (result) {
        budget.charge(result.size);
        reused++;
      } else {
        const dir = path.join(tmp, name);
        const run = (args) => invoke(runtime, dir, args, work);
        if (await invoke(runtime, tmp, ["build-service"], work, input) === noBatch) {
          try {
            await fs.lstat(dir);
            throw new UserError("Refusing to replace service files.");
          } catch (error) {
            if (error.code !== "ENOENT") throw error;
          }
          for (const [step, args] of commands(input).entries())
            await invoke(runtime, step ? dir : tmp, args, work);
        }
        // Older batch workers accept unknown keys. Never package a service
        // whose generated entity ID or implicit grants differ from review.
        for (const m of modules) if (m.singular) {
          const entity = moduleNaming(m).key.slice(0, -2);
          const file = runtime === "go" ? ["internal", entity + ".spec.json"] : ["src", entity + ".spec.js"];
          const saved = await fs.lstat(path.join(dir, file[0], "modules", m.name, file[1])).catch(() => null);
          if (!saved?.isFile()) throw new UserError("The generator did not preserve the singular name. Update the CLI and try again.");
        }
        if (issuer) {
          await run(["add-iam"]);
          if (grants) {
            await fs.writeFile(path.join(dir, ".kimepop/consumer-permissions.json"),
              JSON.stringify(grants, null, 2) + "\n", { mode: 0o600, flag: "wx" });
            await run(["generate"]);
          }
        }
        if (collectService) return;
        const offered = collect && !issuer ? await grantsFor(plans[i], dir, run) : [];
        const packet = await archive.collect(dir, work, budget, prefix);
        work.throwIfAborted();
        await fs.rm(dir, { force: true, recursive: true });
        result = { ...packet, offered, prefix };
        if (key) pending.set(key, result);
      }
      packets[i] = result;
      for (const grant of result.offered) permissions.add(grant);
      completed++;
      report("generating", name);
    }
    // An issuer consumes the explicit grant catalogue. Compile it only once
    // all independent owners have finished, preserving manifest order.
    await parallel(indexes.filter((i) => !services[i].identity), budget.workers, signal, build);
    await parallel(indexes.filter((i) => services[i].identity), 1, signal, build);
    if (collectService) return await collectService(path.join(tmp, d.name));
    for (const [runtime, version] of versions) {
      if (version && version !== await archive.generationVersion(runtime, signal))
        throw new UserError("The CLI or templates changed during generation. Rebuild with one version.");
    }
    report("packaging");
    const zip = await archive.assemble(packets, overlay, signal, budget);
    for (const [key, result] of pending) cache.set(key, result);
    report("ready");
    return zip;
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
};

