// Both CLIs describe an offline rollback in their own words. Accept only
// a complete, documented plan for this service. Do not return CLI logs.
const { UserError } = require("../utils/project");
const formats = {
  sql: {
    start: "Stop writes and preserve a verified snapshot before changing ",
    restore:
      "Use a reviewed restore of the pre-migration snapshot into an isolated database. Reconcile writes since the snapshot.",
  },
  document: {
    start: "Pause writes and preserve a verified backup before changing ",
    restore:
      "Use the previous source and a reviewed snapshot in a separate database. Reconcile later writes.",
    end: "Rollback refuses populated additions. Restore the matching source before restarting.",
  },
  node: {
    start: "Pause writes and back up the database before changing ",
    restore: "Restore a separate copy using the previous source and its reviewed snapshot.",
    end: "Populated additions block rollback. Verify the matching source before restarting.",
  },
};
const fail = () => {
  throw new UserError(
    "Could not verify the offline rollback plan. Check the installed CLI and saved revision files.",
  );
};

module.exports = function rollbackReport(text, design, file) {
  const go = design.runtime === "go";
  const sql = go && ["postgres", "sqlite"].includes(design.database);
  const format = sql ? formats.sql : go ? formats.document : formats.node;
  const version = Number(file.slice(0, 6));
  const changes = text.split(/\r?\n/);
  const start = format.start + file;
  const header = changes.shift();
  if (
    !version ||
    !header.startsWith(start) ||
    (go ? !/^ [a-f0-9]{64}$/.test(header.slice(start.length)) : header !== start + ".")
  )
    fail();
  const result = { file };
  if (sql && version > 1) {
    const previous =
      /^Use matching source for (\d{6}-[a-z][a-z0-9-]{0,63}\.json) [a-f0-9]{64} and run migrate verify before restoring traffic\.$/.exec(
        changes.pop(),
      );
    if (!previous || Number(previous[1].slice(0, 6)) !== version - 1) fail();
    result.previous = previous[1];
  }
  if (changes.length === 1 && changes[0] === format.restore)
    return { ...result, restoreRequired: true, changes: [], operations: [] };
  if (
    version === 1 ||
    (sql
      ? changes.shift() !== "Use migrate rollback after migrate rollback-check for these reversible changes"
      : changes.pop() !== format.end)
  )
    fail();
  if (!changes.length || new Set(changes).size !== changes.length) fail();
  const modules = new Map(design.modules.map((m) => [m.name, new Set(m.fields.map((f) => f.name))]));
  const operations = changes.map((statement) => {
    const index = sql && /^DROP INDEX (kp_[a-f0-9]{24});$/.exec(statement);
    if (index)
      return {
        sql: statement,
        operation: "Drop index",
        object: index[1],
        table: "kp_records",
        origin: "generated",
      };
    const module = (go ? /^Retire unused module ([\w/]+)$/ : /^Retire unused module:([\w/]+)$/).exec(
      statement,
    );
    if (module && modules.has(module[1]))
      return { sql: statement, operation: "Retire unused module", module: module[1], origin: "declared" };
    const field = /^Retire unused ([\w/]+)\.(\w+)$/.exec(statement);
    if (!field || !modules.get(field[1])?.has(field[2])) fail();
    return {
      sql: statement,
      operation: "Retire unused field",
      module: field[1],
      fields: [{ name: field[2] }],
      origin: "declared",
    };
  });
  return { ...result, restoreRequired: false, changes, operations };
};
