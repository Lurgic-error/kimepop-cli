// A CSV is a set of explicit cells, never a request to run a bulk fill.
// Reconstruct the allowed cells from live records inside the existing
// preview/apply transaction. CSV columns do not grant field access.
const fs = require("node:fs");
const { UserError } = require("../utils/project");
const { numberKey } = require("../templates/core/utils/numbering");
const header = "module,id,version,field,type,scope,value";
const maxBytes = 256 * 1024,
  maxRows = 1000;
const secret =
  /password|credential|token|secret|authorization|privatekey|api[_-]?key|otp|passkey|recoverycodes|mfakey|deliverykey|sessioncookie/i;
const reject = (message) => {
  throw new UserError("CSV " + message);
};
function csvInput(options) {
  if (!options.csvTemplate && options.csv === undefined) return;
  if (
    options.values !== undefined ||
    (options.csvTemplate && (options.csv !== undefined || options.approve !== undefined))
  )
    reject("templates, CSV input and JSON corrections are separate modes. Only a preview may be approved.");
  if (options.csvTemplate) return { template: true };
  const bytes = Buffer.alloc(maxBytes + 1);
  let fd,
    used = 0;
  try {
    fd = options.csv === "-" ? 0 : fs.openSync(options.csv, "r");
    while (used < bytes.length) {
      const n = fs.readSync(fd, bytes, used, bytes.length - used, null);
      if (!n) break;
      used += n;
    }
    if (!used || used > maxBytes) throw Error();
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used)) };
  } catch {
    reject("input must be a nonempty UTF-8 file up to 256 KiB.");
  } finally {
    if (fd !== undefined && fd !== 0) fs.closeSync(fd);
  }
}

// Parse comma-delimited UTF-8 with quoted cells, escaped quotes and LF or CRLF.
// No delimiter guessing, spreadsheet expressions or implicit type conversion.
function parse(text) {
  text = text.replaceAll("\r\n", "\n");
  if (text.includes("\0") || text.includes("\r")) reject("contains invalid control characters.");
  const rows = [];
  let cell = "",
    row = [],
    quoted = false,
    closed = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === undefined) reject("has an unterminated quote.");
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === "," || c === "\n" || c === undefined) {
      if (c !== "," && !closed && !cell && !row.length) continue;
      row.push(cell);
      cell = "";
      closed = false;
      if (row.length > 7) reject("must have seven columns.");
      if (c === ",") continue;
      if (row.length !== 7 || rows.length > maxRows)
        reject("must use the template header and up to 1,000 cells.");
      rows.push(row);
      row = [];
    } else if (closed) reject("has text outside a quoted cell.");
    else if (c === '"') {
      if (cell) reject("has a misplaced quote.");
      quoted = true;
    } else cell += c;
  }
  if (rows.shift()?.join(",") !== header) reject("header must match the downloaded template.");
  return rows;
}
function typed(value, type, n) {
  const invalid = () => reject("row " + n + " has an invalid " + type + " value.");
  if (Buffer.byteLength(value) > 4096) invalid();
  if (type === "boolean") {
    if (value !== "true" && value !== "false") invalid();
    return value === "true";
  }
  if (type === "integer" || type === "number") {
    if (!/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)) invalid();
    const number = Number(value);
    if (value.includes(".")) {
      if (type === "integer" || value.replace(/[-.]/g, "").length > 15) invalid();
    } else if (!Number.isSafeInteger(number)) invalid();
    return number;
  }
  if (!value.trim() || value.includes("\ufeff") || /^\s*[=+@-]/u.test(value)) invalid();
  return value;
}
function corrections(batch, plan, ctx, records, fields, problem) {
  const { target, identity, spec } = ctx;
  const eligible = fields.filter(
    (f) =>
      f.updatable !== false &&
      f.inList !== false &&
      !secret.test(f.name) &&
      /^[a-z][a-z0-9_]{0,62}$/i.test(f.name),
  );
  const allowed = new Map(),
    ids = new Set();
  const scope = numberKey([identity, process.env.TENANT_ID || "", target]);
  for (const { row } of records) {
    const id = row[spec.naming.idField];
    if (
      typeof id !== "string" ||
      !/^[a-zA-Z0-9_.:-]{1,128}$/.test(id) ||
      ids.has(id) ||
      !Number.isSafeInteger(row.version) ||
      row.version < 1 ||
      row.version >= Number.MAX_SAFE_INTEGER
    )
      reject("requires unique public record IDs and versions.");
    ids.add(id);
    if (row.isArchived || row.status === "archived") continue;
    for (const f of eligible) {
      if (Object.hasOwn(row, f.name) && !problem(f, row[f.name])) continue;
      const columns = [target, "id:" + id, row.version, f.name, f.type];
      // A row tag detects accidental changes to public identifiers, types,
      // project or tenant. It never contains stored values.
      const key = columns.join(",") + ",row-" + numberKey([scope, ...columns]).slice(0, 24);
      allowed.set(key, { id, field: f.name, type: f.type });
      if (allowed.size > maxRows) reject("template exceeds 1,000 cells. Use a reviewed offline migration.");
    }
  }
  if (batch.template) {
    plan.template = header + "\r\n" + [...allowed.keys()].map((key) => key + ",\r\n").join("");
    if (Buffer.byteLength(plan.template) > maxBytes)
      reject("template exceeds 256 KiB. Use a reviewed offline migration.");
    plan.cells = allowed.size;
    return;
  }
  const edits = [];
  for (const [i, columns] of parse(batch.text).entries()) {
    const key = columns.slice(0, 6).join(","),
      field = allowed.get(key);
    if (!field || columns.slice(0, 6).some((c) => c.includes(",")))
      reject("row " + (i + 2) + " is duplicated, protected or stale. Download a fresh template.");
    allowed.delete(key);
    if (columns[6] !== "")
      edits.push({ id: field.id, field: field.field, value: typed(columns[6], field.type, i + 2) });
  }
  if (!edits.length) reject("needs at least one nonempty correction.");
  return edits;
}
module.exports = { csvInput, corrections };
