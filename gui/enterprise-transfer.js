// Reviewed enterprise and isolated Node operations run only on the trusted console host.
// No API token, shell fragment, destination, key or native review code can
// be supplied by the browser. A saved claim fences a second console process.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { isDeepStrictEqual: same, promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const { readJSON, writeJSON, digest: fingerprint } = require("./settings");
const profile = require("./enterprise-tenant-profile");

const uuid = (v) =>
  typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const digest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const changed = () =>
  new UserError("The project, profile or operation changed. Review the current operation.");
const blocked = () => new UserError("Check the last tenant operation before starting another one.");
const running = new Set();
const countKeys = (action) =>
  action === "tenant-provision"
    ? ["version", "modules"]
    : ["version", "tables", "rows", "records", "audits", "files", "outbox"];

async function native(root, target, approval) {
  if (target.node) return require("./tenant-node-transfer")(target);
  const action = target.summary.action;
  const counts = countKeys(action);
  const args = ["migrate", action, ...(approval ? ["--approve", approval] : ["--preview"])];
  try {
    const run = exec(target.command, args, {
      cwd: root,
      env: target.environment,
      maxBuffer: 16384,
      timeout: 125000,
    });
    run.child.stdin.end();
    const result = JSON.parse((await run).stdout);
    if (
      result.action !== action ||
      result.status !== (approval ? "complete" : "preview") ||
      !digest(result.checksum) ||
      (!approval && !digest(result.approval)) ||
      !counts.every((k) => Number.isSafeInteger(result[k]) && result[k] >= 0) ||
      !result.version
    )
      throw changed();
    const restore = action === "tenant-import";
    if (
      action === "tenant-provision" &&
      (result.role !== target.summary.role || result.schema !== target.summary.schema)
    )
      throw changed();
    if (restore && (!digest(result.sha256) || !Number.isSafeInteger(result.bytes) || result.bytes <= 0))
      throw changed();
    return {
      approval: result.approval,
      values: {
        ...target.summary,
        checksum: result.checksum,
        ...(restore && { sha256: result.sha256, bytes: result.bytes }),
        ...Object.fromEntries(counts.map((k) => [k, result[k]])),
      },
    };
  } catch {
    if (action === "tenant-provision")
      throw new UserError(
        "Check the Go CLI, tracked migrations, PostgreSQL owner, unused schema name and restricted NOLOGIN role.",
      );
    throw new UserError(
      "Cannot confirm the reviewed transfer. Check the project CLI, migration state, scope and private archive.",
    );
  }
}

async function proof(archive) {
  const before = profile.regular(archive);
  const handle = await fs.promises.open(archive, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const hash = createHash("sha256");
    const info = await handle.stat({ bigint: true });
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    const after = await handle.stat({ bigint: true });
    if (
      !same(before, [String(info.dev), String(info.ino)]) ||
      !same(before, profile.regular(archive)) ||
      !info.size ||
      info.size !== after.size ||
      info.ctimeNs !== after.ctimeNs
    )
      throw changed();
    return { bytes: Number(info.size), sha256: hash.digest("hex") };
  } finally {
    await handle.close();
  }
}

module.exports = function transfers(ctx) {
  let pending,
    sequence = 0;
  const history = require("./migration-history")(ctx.stateDir);
  const active = path.join(ctx.stateDir, "tenant-operation.pending");
  const latest = path.join(ctx.stateDir, "tenant-operation.latest");
  const rejected = path.join(ctx.stateDir, "tenant-operation.rejected");
  const withdrawals = path.join(ctx.stateDir, "tenant-operation.withdrawals");
  const withdrawalLimit = 64;
  const get = (file) => readJSON(file, null);
  // Only unsubmitted reviews can be withdrawn. Retain the attempt and its
  // operator scope separately so a lost response can be checked without
  // overwriting a real operation's receipt or recording a database action.
  function cancelled() {
    const entries = readJSON(withdrawals, []);
    if (
      !Array.isArray(entries) ||
      entries.length > withdrawalLimit ||
      entries.some((entry) => !uuid(entry?.id) || !digest(entry.profile))
    )
      throw blocked();
    return entries;
  }
  function report(item, target) {
    if (!item || item.profile !== target.profile || !uuid(item.id)) throw blocked();
    const status =
      item.status === "pending" ? (running.has(item.id) ? "running" : "unconfirmed") : item.status;
    if (!["running", "unconfirmed", "rejected", "complete"].includes(status)) throw blocked();
    const out = { ...target.summary, id: item.id, status };
    if (status === "complete") {
      const counts = countKeys(target.summary.action);
      const transfer = target.summary.action !== "tenant-provision";
      if (
        (transfer && (!digest(item.sha256) || !Number.isSafeInteger(item.bytes))) ||
        !digest(item.checksum) ||
        !counts.every((k) => Number.isSafeInteger(item[k]) && item[k] >= 0)
      )
        throw blocked();
      for (const k of [...counts, "checksum", ...(transfer ? ["sha256", "bytes"] : [])]) out[k] = item[k];
    }
    return out;
  }
  function state(target) {
    if (fs.existsSync(active)) return report(get(active), target);
    const previous = get(latest);
    if (previous && previous.profile === target.profile) return report(previous, target);
  }
  async function recoverNode(target, receipt) {
    // A missing or changed journal, file or profile keeps the write fenced.
    // Only the original attempt can be reconciled. Never rerun the command.
    const start = get(active);
    const worker = require("./operation-worker");
    if (start?.id !== receipt.id || start.revision !== target.revision ||
        !digest(start.plan) || ctx.busy() ||
        (start.pid !== process.pid && worker.alive(start))) return receipt;
    const lock = active + ".recovery";
    const token = randomUUID();
    try {
      worker.takeLock(lock, token);
      const values = await require("./tenant-node-transfer")(target, { recover: start });
      if (!same(start, get(active)) || profile(ctx)?.revision !== start.revision ||
          worker.ownerOf(lock)?.token !== token) return receipt;
      const finished = { ...start, ...values, status: "complete" };
      history.reconcileTransfer({
        id: start.id, kind: values.action, target: values.service,
        revision: target.source, checksum: values.checksum,
      });
      writeJSON(latest, finished);
      fs.unlinkSync(active);
      return report(finished, target);
    } catch {
      return receipt;
    } finally {
      if (worker.ownerOf(lock)?.token === token) fs.unlinkSync(lock);
    }
  }
  function current(revision) {
    if (ctx.busy())
      throw new UserError("Stop this service and finish active jobs before reviewing the operation.");
    const target = profile(ctx);
    if (!target || target.revision !== revision) throw changed();
    const existing = state(target);
    if (existing && existing.status !== "rejected") throw blocked();
    return target;
  }
  async function review(revision) {
    const attempt = ++sequence;
    pending = undefined;
    const target = current(revision);
    const result = await native(ctx.root, target);
    if (sequence !== attempt || current(revision).revision !== target.revision) throw changed();
    const id = randomUUID();
    pending = { id, revision, result, profile: target.profile, expires: Date.now() + 5 * 60 * 1000 };
    return { id, ...result.values };
  }
  async function commit(id) {
    const plan = pending;
    if (!plan || plan.id !== id) throw changed();
    pending = undefined;
    ++sequence;
    let target;
    const start = { id, profile: plan.profile, status: "pending" };
    try {
      if (plan.expires < Date.now()) throw changed();
      target = current(plan.revision);
      if (target.node) Object.assign(start, {
        pid: process.pid, revision: target.revision, plan: fingerprint(plan.result.values),
      });
      fs.writeFileSync(active, JSON.stringify(start), { flag: "wx", mode: 0o600, flush: true });
    } catch (problem) {
      // No native write started. Preserve this attempt independently of
      // another operation's claim or its last successful receipt.
      writeJSON(rejected, { ...start, status: "rejected" });
      throw problem instanceof UserError ? problem : blocked();
    }
    let submitted = false,
      begun = false;
    running.add(id);
    const finish = (item) => {
      writeJSON(latest, item);
      if (begun) {
        history.finish({ id, status: item.status });
        begun = false;
      }
      fs.unlinkSync(active);
      return report(item, target);
    };
    try {
      history.begin({
        id,
        kind: target.summary.action,
        target: target.summary.service,
        revision: target.source,
        plan: plan.result.values,
      });
      begun = true;
      // A changed record with the same count invalidates the approval too.
      // The migration transaction checks this a second time before writing.
      const fresh = await native(ctx.root, target);
      function recheck() {
        if (profile(ctx)?.revision !== plan.revision || ctx.serviceBusy() ||
            plan.expires < Date.now() || !same(get(active), start) || !history.owns(id)) throw changed();
      }
      if (!same(fresh, plan.result)) throw changed();
      recheck();
      submitted = !target.node;
      const result = target.node
        ? await require("./tenant-node-transfer")(target, {
            approve: { ...start, approval: fresh.approval, recheck, submitted: () => { submitted = true; } },
          })
        : await native(ctx.root, target, fresh.approval);
      if (!same(result.values, fresh.values)) throw changed();
      const evidence = target.archive ? await proof(target.archive) : {};
      if (result.evidence && !same(evidence, result.evidence)) throw changed();
      if (
        result.values.sha256 &&
        (evidence.sha256 !== result.values.sha256 || evidence.bytes !== result.values.bytes)
      )
        throw changed();
      return finish({ ...start, ...result.values, ...evidence, status: "complete" });
    } catch {
      if (!submitted) {
        finish({ ...start, status: "rejected" });
        throw changed();
      }
      // There is no safe automatic retry after a process or file failure.
      // Keep the durable claim until an operator reconciles the journal.
      if (begun) history.finish({ id, status: "unconfirmed" });
      return report({ ...start, status: "unconfirmed" }, target);
    } finally {
      running.delete(id);
    }
  }
  return async function handle(body) {
    const { operation, id } = body;
    const exact = (...keys) => profile.exact(body, ["action", "operation", ...keys]);
    try {
      if (operation === "read" && exact()) {
        const target = profile(ctx);
        if (!target) return { state: "disabled" };
        return { state: "available", revision: target.revision, ...target.summary, receipt: state(target) };
      }
      if (operation === "review" && exact("revision") && digest(body.revision))
        return await review(body.revision);
      if (uuid(id)) {
        if (operation === "commit" && exact("id", "confirmed") && body.confirmed === true)
          return await commit(id);
        if (operation === "cancel" && exact("id") && pending?.id === id) {
          if (profile(ctx)?.profile !== pending.profile) throw changed();
          const entries = [...cancelled(), { id, profile: pending.profile }];
          writeJSON(withdrawals, entries.slice(-withdrawalLimit));
          pending = undefined;
          return { id, status: "cancelled" };
        }
        if (operation === "status" && exact("id")) {
          const target = profile(ctx);
          if (pending?.id === id && target?.profile === pending.profile)
            return { id, status: "awaiting" };
          const receipt = target && state(target);
          if (receipt?.id === id) {
            if (target.node && receipt.status === "unconfirmed") return await recoverNode(target, receipt);
            return receipt;
          }
          const denied = get(rejected);
          if (target && denied?.id === id && denied.status === "rejected") return report(denied, target);
          if (target && cancelled().some((entry) => entry.id === id && entry.profile === target.profile))
            return { id, status: "cancelled" };
          throw blocked();
        }
      }
      throw changed();
    } catch (error) {
      if (error instanceof UserError) throw error;
      throw blocked();
    }
  };
};
