// A local developer may record a manual assessment of a persisted requirement.
// It conveys no service role, workflow authority, release approval, or proof
// about another installation. Imported designs cannot supply these decisions.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { UserError } = require("../utils/project");
const { digest, readJSON, writeJSON } = require("./settings");
const { takeLock, ownerOf } = require("./operation-worker");
const selection = Symbol("trusted requirement owner");
const basis = new Set(["inspection", "execution", "withdraw"]);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hash = /^[a-f0-9]{64}$/;
const matches = (s, re) => typeof s === "string" && re.test(s) && !s.includes("\n");
function check(valid, message = "Refresh the saved report before reviewing this requirement.") {
  if (!valid) throw new UserError(message);
}

// Only the server may bind a workspace grant to one of its own member grants.
function bind(body, sessions, member) {
  body[selection] = () => {
    const parent = sessions.get(body.parent);
    const service = sessions.get(member);
    check(parent?.isWorkspace && service && !service.deployment && !service.isWorkspace);
    parent.assertSelection();
    const revision = body.workspaceRevision;
    const dir = parent.service({ name: body.service, revision });
    check(parent.children.get(dir) === member);
    service.assertSelection();
    const snapshot = parent.graph({ revision });
    check(
      snapshot.persisted && !snapshot.drift && snapshot.revision === revision,
      "Save the architecture and refresh the workspace before recording acceptance.",
    );
    const linked = snapshot.architecture.requirements.filter(r=>r.service===body.service && r.implementation &&
      (body.verb==="list" || body.requirement===r.id));
    if(linked.length && body.verb!=="status"){
      const { fileIndex, compareImplementation } = require("./web/implementation-map.mjs");
      const files=fileIndex(parent.graph({ revision, implementations:true }).files);
      for (const req of linked) {
        check(compareImplementation(req,files).status==="matched",
          "Review the source links for "+req.id+" before recording acceptance.");
      }
    }
    return snapshot.architecture;
  };
}

function saved(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  const issue = "Check the private requirement review history before continuing.";
  check(!info || (info.isFile() && info.nlink === 1 && info.size <= 8 << 20), issue);
  const history = readJSON(file, []);
  check(Array.isArray(history), issue);
  const latest = new Map(),
    ids = new Map();
  for (const entry of history) {
    check(
      entry &&
        Object.keys(entry).sort().join(",") === "at,basis,id,key" &&
        matches(entry.key, hash) &&
        matches(entry.id, uuid) &&
        !ids.has(entry.id) &&
        basis.has(entry.basis) &&
        typeof entry.at === "string" &&
        Number.isFinite(Date.parse(entry.at)) &&
        new Date(entry.at).toISOString() === entry.at,
      issue,
    );
    const last = latest.get(entry.key);
    check((!!last && last.basis !== "withdraw") === (entry.basis === "withdraw"), issue);
    ids.set(entry.id, entry);
    latest.set(entry.key, entry);
  }
  return { latest, history, ids };
}
function publicDecision(entry) {
  if (!entry) return null;
  const { id, at, basis } = entry;
  return { id, at, basis };
}

function review(ctx, body, file, loadEvidence) {
  const extra = {
    list: [],
    record: ["requirement", "id", "confirmed", "basis", "version"],
    status: ["requirement", "id"],
  };
  check(
    typeof body[selection] === "function" && typeof body.verb === "string" && Object.hasOwn(extra, body.verb),
  );
  const fields = [
    "operation",
    "verb",
    "parent",
    "service",
    "workspaceRevision",
    "archiveScope",
    "revision",
    "consoleOrigin",
    "action",
    ...extra[body.verb],
  ];
  check(
    Object.keys(body).every((k) => fields.includes(k)) &&
      body.revision === ctx.revision &&
      matches(body.workspaceRevision, hash),
  );
  const record = body.verb === "record";
  if (body.verb !== "list") check(matches(body.id, uuid) && typeof body.requirement === "string");
  if (record)
    check(
      body.confirmed === true && basis.has(body.basis) && matches(body.version, hash),
      "Confirm the reviewed requirement and its evidence.",
    );
  // Serialize against API Studio itself. Read the latest matching run again
  // after taking its writer lock. No network calls occur inside the lock.
  const lock = file + ".lock",
    token = randomUUID();
  if (record) {
    try {
      takeLock(lock, token);
    } catch {
      throw new UserError("API Studio is saving changes. Check status and refresh the report.");
    }
  }
  try {
    const project = body[selection]();
    ctx.check();
    const library = loadEvidence();
    const tests = new Map();
    for (const test of library.tests) {
      check(!tests.has(test.id));
      tests.set(test.id, test);
    }
    const historyFile = path.join(ctx.stateDir, "requirement-reviews-" + ctx.scope + ".json");
    const { latest, ids, history } = saved(historyFile);
    const rows = [];
    for (const req of project.requirements) {
      if (
        req.service !== body.service ||
        !req.test ||
        req.disposition ||
        !req.criteria?.trim() ||
        !req.owner?.trim()
      )
        continue;
      const test = tests.get(req.test),
        run = test?.result;
      if (
        !run?.passed ||
        test.stale !== false ||
        test.route !== req.operation ||
        test.module !== req.module ||
        run.source !== ctx.revision ||
        !matches(run.runId, uuid) ||
        !Number.isInteger(run.status)
      )
        continue;
      // The saved criteria, project, member, exact run and source must all
      // continue to match. Switching account invalidates an open decision.
      const key = digest([project.project.id, body.workspaceRevision, req, run, ctx.scope]);
      const last = latest.get(key);
      const version = digest([key, body.archiveScope, last?.id || ""]);
      if (body.verb === "list") {
        rows.push({
          id: req.id,
          run: run.runId,
          test: req.test,
          source: run.source,
          version,
          decision: publicDecision(last),
        });
        continue;
      }
      if (req.id !== body.requirement) continue;
      const prior = ids.get(body.id);
      if (!record) {
        check(!prior || prior.key === key);
        return {
          state: prior ? "complete" : "unconfirmed",
          decision: publicDecision(prior),
          current: prior === last && !!prior,
        };
      }
      check(!prior, "This decision was already submitted. Check status.");
      check(version === body.version, "The report or its review changed. Prepare the report again.");
      const accepted = !!last && last.basis !== "withdraw";
      check(accepted === (body.basis === "withdraw"));
      const entry = { id: body.id, key, basis: body.basis, at: new Date().toISOString() };
      history.push(entry);
      check(
        Buffer.byteLength(JSON.stringify(history, null, 2)) + 1 <= 8 << 20,
        "The local review history is full.",
      );
      writeJSON(historyFile, history);
      return { state: "complete", current: true, decision: publicDecision(entry) };
    }
    check(
      body.verb === "list",
      "The requirement no longer has a current passing assertion. Prepare the report again.",
    );
    return { rows };
  } finally {
    if (record && ownerOf(lock)?.token === token) fs.unlinkSync(lock);
  }
}
module.exports = { bind, review };
