// Separate host path for kimepop-go manifest workspaces. A local grant for
// one service or a services.json workspace cannot start a manifest command.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual: equal } = require("node:util");
const { UserError } = require("../utils/project");
const { writeJSON } = require("./settings");
const { exact } = require("./enterprise-tenant-profile");
const config = require("./go-workspace-profile");
const commands = require("./go-workspace-command");
const { directory, identity, snapshot, inventory, fail, exists } = config;
const idOK = (id) =>
  typeof id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
const jobs = new Map();
const busy = () => fail("Check the current workspace command before starting another.");
const safe = (error) => {
  if (error instanceof UserError) throw error;
  fail();
};
const limit = 64;
const previousTree = /^\.kimepop-previous-[0-9]+\/workspace$/;
function proof(item, scope, pending = false) {
  if (!item || item.scope !== scope || !idOK(item.id) || !Object.hasOwn(commands.diagnostic, item.task))
    busy();
  const { id, task, state, targets, ports, message, previous } = item;
  const states = pending
    ? ["running", "stopping", "launched"]
    : ["cancelled", "rejected", "failed", "stopped", "complete"];
  if (
    typeof task !== "string" ||
    !states.includes(state) ||
    !Array.isArray(targets) ||
    !targets.length ||
    !targets.every(config.allowedName) ||
    new Set(targets).size !== targets.length ||
    (["stopped", "stopping", "launched"].includes(state) && task !== "up") ||
    (task === "up" && state === "complete")
  )
    busy();
  const result = { id, task, state, targets };
  if (task === "up" && state !== "cancelled") {
    if (
      !Array.isArray(ports) ||
      ports.length !== targets.length ||
      !ports.every(
        (p, i) =>
          exact(p, ["name", "port"]) &&
          p.name === targets[i] &&
          Number.isInteger(p.port) &&
          p.port >= 1024 &&
          p.port <= 65535,
      )
    )
      busy();
    result.ports = ports;
  }
  if (state === "complete" && task === "sync") {
    if (typeof previous !== "string" || !previousTree.test(previous)) busy();
    result.previous = previous;
  }
  if (state === "failed") {
    if (message !== commands.diagnostic[task]) busy();
    result.message = message;
  }
  if (!exact(item, ["scope", ...Object.keys(result)])) busy();
  return result;
}

function journal(binding) {
  const claim = path.join(binding.locks, "pending.json"),
    history = path.join(binding.locks, "outcomes.json");
  const entries = () => {
    const list = exists(history) ? config.privateJSON(history) : [];
    if (!Array.isArray(list) || list.length > limit) busy();
    return list;
  };
  function active() {
    if (!exists(claim)) return;
    const item = config.privateJSON(claim);
    const view = proof(item, binding.scope, true);
    if (!jobs.has(item.id)) view.state = "unknown";
    return view;
  }
  function store(view) {
    const recent = entries().filter((item) => item.id !== view.id);
    writeJSON(history, [...recent.slice(1 - limit), { ...view, scope: binding.scope }]);
  }
  function begin(view) {
    try {
      fs.writeFileSync(claim, JSON.stringify({ ...view, scope: binding.scope }), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
    } catch {
      busy();
    }
  }
  function update(view, terminal = false) {
    const previous = active();
    if (!previous || previous.id !== view.id) busy();
    if (terminal) {
      store(view);
      fs.unlinkSync(claim);
    } else writeJSON(claim, { ...view, scope: binding.scope });
  }
  function lookup(id) {
    const running = active();
    if (running?.id === id) return running;
    return proof(
      entries().find((item) => item.id === id),
      binding.scope,
    );
  }
  function latest() {
    const current = active();
    if (current) return current;
    const last = entries().findLast((item) => item.scope === binding.scope && item.state !== "cancelled");
    return last && proof(last, binding.scope);
  }
  return { active, begin, store, update, lookup, latest };
}

module.exports = function goWorkspace(root, trusted) {
  const file = trusted ? process.env.KIMEPOP_GUI_GO_WORKSPACE : null;
  const marker = (name) => !!exists(path.join(root, name));
  const generated = marker("go.work") && marker("registry.json") && marker("release.json");
  if (!generated && !marker("workspace.json")) return null;
  let anchor = directory(root),
    owner,
    reviewing = false,
    closed = false;
  const pending = new Map();
  let activeID;
  const selected = () => {
    if (!equal(directory(root), anchor)) commands.changed();
  };
  function binding() {
    if (!file) fail("Open this folder from a terminal with the private Go workspace profile.");
    selected();
    const target = identity(root, file);
    if (owner && target.scope !== owner) commands.changed();
    owner = target.scope;
    return target;
  }
  function read() {
    const view = {
      goWorkspace: true,
      configured: false,
      name: path.basename(root),
      installed: generated,
      services: [],
    };
    try {
      selected();
      if (!file) {
        if (generated) {
          const state = inventory(root);
          view.services = state.services;
          view.revision = state.sourceHash;
        }
        return view;
      }
      const current = binding();
      const state = snapshot(current);
      return {
        ...view,
        configured: true,
        name: current.name,
        installed: state.installed,
        services: state.services,
        revision: state.revision,
        canLaunch: !!current.envDir,
        receipt: journal(current).latest(),
      };
    } catch (error) {
      return {
        ...view,
        error:
          error instanceof UserError
            ? error.message
            : "Check the operator profile, source directory and generated workspace files.",
      };
    }
  }
  async function review(body) {
    const current = binding();
    if (reviewing || journal(current).active()) busy();
    commands.options(body.task, body);
    const start = snapshot(current);
    reviewing = true;
    try {
      const proposal = await commands.preview(current, start, body);
      if (closed || snapshot(binding()).revision !== body.revision || journal(current).active())
        commands.changed();
      const id = randomUUID();
      for (const [key, old] of pending) if (old.expires < Date.now()) pending.delete(key);
      if (pending.size >= limit) fail("Finish or close an outstanding workspace review.");
      const view = { id, state: "reviewed", task: body.task, ...proposal.value };
      if (body.rename) view.rename = body.rename;
      if (body.move) view.move = body.move;
      pending.set(id, { ...proposal, body, view, expires: Date.now() + 300000 });
      return view;
    } finally {
      reviewing = false;
    }
  }
  function stop(id) {
    const job = jobs.get(id);
    if (!job || job.task !== "up" || job.stopping || job.scope !== owner) commands.changed();
    job.stopping = true;
    job.command.stop();
    job.report.state = "stopping";
    job.receipts.update(job.report);
    return job.report;
  }
  function finish(job, result) {
    const { target, report, task, entry, receipts } = job;
    try {
      if (result.invalid || result.signal) {
        if (commands.modifies(task) || task === "up") return; // Leave uncertain writes fenced.
        report.state = "failed";
      } else if (task === "up" && job.stopping) {
        report.state = "stopped";
      } else if (result.code !== 0 || task === "up") {
        report.state = "failed";
      } else {
        if (task === "sync") {
          const previous = result.output.trimEnd().split("\n").at(-1);
          if (!previous.startsWith("previous tree ")) return;
          const prior = previous.slice("previous tree ".length);
          const relative = path.relative(path.dirname(target.output), prior);
          if (!previousTree.test(relative) || !equal(directory(prior), entry)) return;
          report.previous = relative;
          if (root === target.output) anchor = directory(root);
        }
        if (commands.modifies(task)) {
          const delivered = inventory(target.output);
          if (!equal(delivered.managed, job.services)) return;
        }
        report.state = "complete";
      }
      if (report.state === "failed") report.message = commands.diagnostic[task];
      receipts.update(report, true);
    } catch {
      // A lost completion receipt must never unlock a repeated write.
    } finally {
      jobs.delete(report.id);
      if (activeID === report.id) activeID = undefined;
      if (job.work) fs.rmSync(job.work, { recursive: true, force: true });
    }
  }
  function apply(target, receipts, id) {
    if (reviewing || receipts.active() || activeID) busy();
    const plan = pending.get(id);
    if (!plan) commands.changed();
    pending.delete(id);
    const { task, revision } = plan.body;
    const report = { id, task, state: "running", targets: plan.value.targets };
    if (plan.value.ports) report.ports = plan.value.ports;
    let work,
      claimed = false;
    try {
      if (closed || plan.expires < Date.now() || plan.value.files?.length === 0) commands.changed();
      if (!commands.modifies(task)) work = config.staging(target);
      const state = snapshot(target, work ? path.join(work, "source") : undefined);
      if (state.revision !== revision) commands.changed();
      receipts.begin(report);
      claimed = true;
      const job = {
        task,
        report,
        receipts,
        target,
        work,
        scope: target.scope,
        entry: state.entry,
        services: plan.value.services,
      };
      job.command = commands.run(target, state, plan, work, () => {
        if (job.stopping) return;
        report.state = "launched";
        receipts.update(report);
      });
      jobs.set(id, job);
      activeID = id;
      job.command.result.then((result) => finish(job, result));
      return report;
    } catch (error) {
      if (work) fs.rmSync(work, { recursive: true, force: true });
      report.state = "rejected";
      if (claimed) receipts.update(report, true);
      else if (!receipts.active()) receipts.store(report);
      safe(error);
    }
  }
  async function handle(body) {
    try {
      if (closed) commands.changed();
      if (body.action === "member" && exact(body, ["action", "revision", "name"])) {
        selected();
        const current = file ? snapshot(binding()) : inventory(root);
        if ((current.revision || current.sourceHash) !== body.revision || !current.members?.has(body.name))
          commands.changed();
        return current.members.get(body.name);
      }
      if (body.action === "review") return await review(body);
      const { action, id } = body;
      if (!idOK(id)) commands.changed();
      if (action === "stop" && exact(body, ["action", "id", "confirmed"]) && body.confirmed === true)
        return stop(id);
      const target = binding(),
        receipts = journal(target);
      if (action === "status" && exact(body, ["action", "id"]))
        return pending.get(id)?.view || receipts.lookup(id);
      if (action === "cancel" && exact(body, ["action", "id"])) {
        const plan = pending.get(id);
        if (!plan) commands.changed();
        const item = { id, task: plan.body.task, state: "cancelled", targets: plan.value.targets };
        receipts.store(item);
        pending.delete(id);
        return item;
      }
      if (action === "apply" && exact(body, ["action", "id", "confirmed"]) && body.confirmed === true)
        return apply(target, receipts, id);
      commands.changed();
    } catch (error) {
      safe(error);
    }
  }
  function close() {
    closed = true;
    pending.clear();
    const job = jobs.get(activeID);
    if (job?.task === "up" && !job.stopping)
      try {
        stop(activeID);
      } catch {
        job.command.stop();
      }
  }
  return { goWorkspace: true, read, assertSelection: selected, commands: handle, operations: { close } };
};
