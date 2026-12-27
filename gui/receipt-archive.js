// The operator provisions one private destination per project. Only the
// verified journal prefix is eligible. A submitted destination is never reused.
const fs = require("node:fs"),
  path = require("node:path");
const { createHash } = require("node:crypto");
const execute = require("node:util").promisify(require("node:child_process").execFile);
const { UserError } = require("../utils/project");
const { readJSON } = require("./settings");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fail = (message) => {
  throw new UserError(message);
};
// Original reservations and confirmations are each published once. Two
// processes can reconcile a lost reply, but a late result cannot change the
// retained version selected by the first successful verification.
function publish(temp, name, file, record) {
  const stage = path.join(temp, name);
  fs.writeFileSync(stage, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
  fs.linkSync(stage, file);
}
function validVersion(version) {
  return typeof version === "string" && /^[!-~]{1,1024}$/.test(version) && version !== "null";
}
function destination(dir, target) {
  const file = path.join(dir, target ? "service-archive.json" : "archive.json");
  if (!fs.existsSync(file)) return null;
  try {
    const info = fs.lstatSync(file);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.mode & 0o077 ||
      info.size > 65536 ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw Error();
    const config = readJSON(file);
    if (
      target &&
      (config.module !== target.module ||
        config.recordId !== target.recordId ||
        (config.tenant || "") !== target.tenant)
    )
      return null;
    const { origin, put, head, until, kms } = config;
    const u = new URL(head);
    if (
      ![put, head, origin, until, kms].every((v) => typeof v === "string" && v.trim()) ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(until) ||
      !(Date.parse(until) > Date.now()) ||
      ![u, new URL(put)].every(
        (url) =>
          url.protocol === "https:" &&
          url.origin === origin &&
          !url.username &&
          !url.password &&
          url.search &&
          !url.hash &&
          url.pathname === u.pathname &&
          url.pathname !== "/",
      )
    )
      throw Error();
    return { config, object: origin + u.pathname };
  } catch {
    fail("Check the private archive destination, retention deadline and file permissions.");
  }
}
module.exports = function receiptArchive(dir, activity, service) {
  function prepare() {
    const target = destination(dir, service?.target);
    if (!target) return null;
    const { config, object } = target;
    const file = path.join(dir, "archive-" + hash(object) + ".json");
    const saved = readJSON(file, null);
    if (saved && saved.scope !== service?.scope)
      fail("This archive belongs to another scope. Use the original account, service and profile.");
    const proof = readJSON(file + ".verified", null);
    if (
      proof &&
      (!saved ||
        proof.approval !== saved.approval ||
        !validVersion(proof.version) ||
        (saved.version && saved.version !== proof.version))
    )
      fail("Archive confirmation changed. Restore the original receipt and version.");
    if (proof) saved.version = proof.version; // includes compatibility with earlier combined receipts
    if (saved?.version !== undefined && !validVersion(saved.version))
      fail("Check the original archive version.");
    // Service exports are a bounded visible window. Retain the submitted,
    // sanitized bytes privately so a later page or event never changes HEAD verification.
    const list = service && saved ? saved.events : activity.entries().list;
    if (!Array.isArray(list)) fail("Check the original archive receipt.");
    const count = saved ? saved.count : list.length;
    if (!Number.isInteger(count) || count < 0 || count > list.length)
      fail("Check the original receipt history.");
    // Canonical NDJSON keeps this snapshot reproducible after later appends.
    const bytes = Buffer.from(
      list
        .slice(0, count)
        .map((item) => JSON.stringify(item) + "\n")
        .join(""),
    );
    const sha256 = hash(bytes);
    const approval = hash(
      JSON.stringify([object, config.kms, config.until, count, sha256, ...(service ? [service.scope] : [])]),
    );
    if (saved && saved.approval !== approval)
      fail("Receipt history or archive configuration changed. Check the original destination.");
    const review = {
      object,
      until: config.until,
      count,
      sha256,
      bytes: bytes.length,
      approval,
      state: saved?.version ? "verified" : saved ? "unknown" : "draft",
      version: saved?.version,
    };
    if (service && count) {
      review.newest = list[0].at;
      review.oldest = list[count - 1].at;
    }
    return { review, config, file, bytes, saved, list };
  }
  async function perform(input, upload) {
    const task = prepare();
    if (!task || !task.review.count || task.review.approval !== input.approval)
      fail("Archive review changed. Review the current history again.");
    const { review, config, file, bytes, saved } = task;
    if (upload && input.confirmed !== true) fail("Confirm the retention deadline and destination.");
    if (!upload && !saved) fail("No matching submission. Check the original destination.");
    if (upload && saved) fail("Already submitted. Check status.");
    const record = { count: review.count, approval: review.approval };
    if (service) Object.assign(record, { scope: service.scope, events: task.list });
    const binary = process.env.KIMEPOP_GO || "kimepop-go";
    const temp = fs.mkdtempSync(path.join(dir, ".receipt-"));
    try {
      const source = path.join(temp, "activity.ndjson");
      fs.writeFileSync(source, bytes, { flag: "wx", mode: 0o600 });
      if (upload) {
        try {
          publish(temp, "reservation", file, record);
        } catch {
          fail("Could not reserve this destination. Check status before continuing.");
        }
      }
      const env = {
        PATH: process.env.PATH,
        KIMEPOP_ARCHIVE_ORIGIN: config.origin,
        KIMEPOP_ARCHIVE_HEAD: config.head,
        KIMEPOP_ARCHIVE_KMS_KEY: config.kms,
        KIMEPOP_ARCHIVE_UNTIL: config.until,
      };
      if (upload) env.KIMEPOP_ARCHIVE_PUT = config.put;
      try {
        const { stdout } = await execute(
          binary,
          ["archive", upload ? "put" : "verify", source, review.sha256],
          { env, cwd: dir, timeout: 120000, maxBuffer: 8192 },
        );
        const result = JSON.parse(stdout);
        if (
          result.mode !== "COMPLIANCE" ||
          result.sha256 !== review.sha256 ||
          result.bytes !== bytes.length ||
          !validVersion(result.version) ||
          !(Date.parse(result.retainUntil) >= Date.parse(review.until))
        )
          throw Error();
        const latest = prepare();
        if (!latest?.saved || latest.review.approval !== review.approval)
          fail("The archive configuration changed. Restore the original destination.");
        if (!latest.saved.version) {
          try {
            publish(temp, "confirmation", file + ".verified", {
              approval: review.approval,
              version: result.version,
            });
          } catch (error) {
            if (error.code !== "EEXIST") throw error;
          }
        }
        const current = prepare()?.review;
        if (current?.approval !== review.approval || current.version !== result.version)
          fail("The retained object version changed. Check the original confirmation.");
        return current;
      } catch (error) {
        if (error instanceof UserError) throw error;
        if (saved?.version)
          fail("Could not confirm the current archive. Check access and the original version.");
        return { ...review, state: "unknown" };
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
  return {
    review: () => prepare()?.review || null,
    submit: (d) => perform(d, true),
    verify: (d) => perform(d, false),
  };
};
module.exports.provisioned = (dir, target) => !!destination(dir, target);
