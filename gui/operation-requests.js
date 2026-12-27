// A missing receipt is not proof a write never arrived. Only this project's
// live, unused reservation can prove non-delivery. Never persist form data.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { UserError } = require("../utils/project");

const privateActions = ["buildExport", "removeBuild", "downloadBuild", "reviewReleaseCheck", "checkRelease", "extensionDocs"];
const writes = new Set(
  [
    "start stop restart run release verifyRelease execute extension extensionTest addBundle bindBundle toggleBundle removeBundle installPackages",
    "buildExport removeBuild checkRelease",
    "resolveResult cancel checkBackup recoverBackupLock worker schedule dispatch pause unschedule deadlines deadlineAutomation",
    "notify read plugin storage upload retryMirror checkMirror recoverFile link unlink deleteFile recover-events",
  ].flatMap((group) => group.split(" ")),
);
const fail = (message) => {
  throw new UserError(message);
};

module.exports = function requests(dir) {
  const reservations = new Map();
  const active = new Set();
  function marker(id) {
    if (typeof id !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
      fail("Choose a valid operation ID.");
    return path.join(dir, "cancelled-operation-" + id);
  }
  function reserve(operation) {
    if (!writes.has(operation)) fail("Choose a supported operation.");
    const id = randomUUID();
    // If a tab closes between reservation and submission, bound abandoned
    // entries. Evicted tickets fail closed and are never reported as unsent.
    if (reservations.size >= 4096) reservations.delete(reservations.keys().next().value);
    reservations.set(id, operation);
    return { id };
  }
  function check(id) {
    if (fs.lstatSync(marker(id), { throwIfNoEntry: false })) return { state: "cancelled" };
    if (active.has(id)) return { state: "pending" };
    if (reservations.has(id)) return { state: "unreceived", operation: reservations.get(id) };
    return { state: "unknown" };
  }
  function cancel(id) {
    const prior = check(id);
    if (prior.state === "unknown") fail("Only an unused reservation can be cancelled.");
    if (prior.state !== "unreceived") return prior;
    // Write a private, permanent marker before acknowledging cancellation.
    // Even a partial marker is a denial, including after a host restart.
    fs.writeFileSync(marker(id), "", { flag: "wx", mode: 0o600, flush: true });
    reservations.delete(id);
    return { state: "cancelled" };
  }
  function begin({ id, action, prepared }) {
    const { state, operation } = check(id);
    if (state === "cancelled") fail("This operation was cancelled. Review the saved project.");
    if (state === "pending") fail("Wait for the active operation.");
    if ((prepared || operation) && operation !== action)
      fail("The operation reservation is missing or does not match this action.");
    reservations.delete(id);
    active.add(id);
    return () => active.delete(id);
  }
  return { reserve, check, cancel, begin };
};

// These operations require a directly opened, saved service on this machine.
module.exports.privateAction = ({ action, operation } = {}) =>
  privateActions.includes(action === "reserveOperation" ? operation : action);
