// A candidate has no target connection and no executable text. Existing
// service aliases are recovered from its private, verified snapshot.
const { execFile } = require("node:child_process");
const { UserError } = require("../utils/project");
const { normalizeEntityName } = require("../templates/core/utils/inflection");

function valid(d) {
  const allowed = ["name","runtime","database","module","columns","unique","revision"];
  return !!d && typeof d === "object" && Object.keys(d).every((k) => allowed.includes(k)) &&
    ["go","node"].includes(d.runtime) && ["postgres","sqlite","mysql"].includes(d.database) &&
    typeof d.name === "string" && /^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(d.name) &&
    typeof d.module === "string" && d.module.length <= 127 && /^[A-Za-z][A-Za-z0-9]{0,62}(?:\/[A-Za-z][A-Za-z0-9]{0,62})*$/.test(d.module) &&
    (d.revision === undefined || typeof d.revision === "string" && !!d.revision) &&
    typeof d.unique === "boolean" && Array.isArray(d.columns) && d.columns.length > 0 && d.columns.length <= 8 &&
    d.columns.every((c) => c && Object.keys(c).length === 2 &&
      typeof c.field === "string" && /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(c.field) && [1,-1].includes(c.direction)) &&
    new Set(d.columns.map((c) => c.field)).size === d.columns.length;
}

function managed(d, saved) {
  const { indexIdentity } = require("../commands/indexes");
  const fields = Object.fromEntries(d.columns.map(({field,direction}) => [field,direction]));
  const collection = saved || normalizeEntityName(d.module.split("/").at(-1)).camelSingular;
  const {bucket,declaration} = indexIdentity(d.runtime, d.name, d.module, collection);
  const sql = require("../utils/documentIndexSQL").statement(
    { driver:d.database, bucket, go:d.runtime === "go" }, declaration(fields,d.unique));
  return { sql, sourceOnly:true };
}

function native(d, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.env.KIMEPOP_GO || "kimepop-go", ["preview-index"], {
      timeout:10000, maxBuffer:64 << 10, signal,
      env:{PATH:process.env.PATH},
    }, (error, stdout) => {
      try {
        if (error) throw error;
        const result = JSON.parse(stdout);
        if (result.sourceOnly !== true || typeof result.sql !== "string" || !/^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS kp_/.test(result.sql))
          throw Error();
        resolve({sql:result.sql, sourceOnly:true});
      } catch {
        reject(new UserError("Check the installed kimepop-go version and the index columns."));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(d));
  });
}

async function compile({revision, ...d}, workspace, signal) {
  let saved;
  if (revision !== undefined) {
    workspace.assertSelection();
    const snapshot = workspace.read({recordAccess:true, inspectionAccess:true});
    const design = snapshot.design;
    const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
    if (snapshot.revision !== revision || design.name !== d.name || design.runtime !== d.runtime || driver !== d.database)
      return;
    const m = design.modules.find((m) => m.name === d.module);
    if (!m || m.domain === "iam" || m.lockedViews?.includes("indexes") ||
      d.columns.some((c) => m.lockedIndexes?.includes(c.field))) return;
    saved = m.collection;
  }
  const result = d.runtime === "go" && d.database !== "mysql" ? await native(d, signal) : managed(d, saved);
  if (revision !== undefined) {
    workspace.assertSelection();
    if (workspace.read().revision !== revision) return;
  }
  return result;
}

// The embedded Go host calls this worker for document adapters only.
async function worker() {
  const chunks = [];
  let size = 0;
  const error = new UserError("Invalid document index declaration.");
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) > 8192) throw error;
    chunks.push(chunk);
  }
  let d;
  try { d = JSON.parse(Buffer.concat(chunks)); } catch { throw error; }
  if (!valid(d) || d.revision !== undefined || d.runtime === "go" && d.database !== "mysql") throw error;
  process.stdout.write(JSON.stringify(managed(d)));
}
module.exports = { valid, compile, worker, managed };
