// A historical lastStatusReason cannot authorize a new void. Keep the reason
// supplied to this entity transition separate from the stored metadata.
const reasons = new WeakMap();
function statusMetadata(metadata, reason) {
  if (!reason) return metadata;
  const next = { ...metadata, lastStatusReason: reason };
  if (typeof reason === "string") reasons.set(next, reason.trim());
  return next;
}
const tracked = n => !!(n && (n.gapless || n.reserveUntil || n.voidOn));

function transition(numbering, prior, status, reason, archive, creating) {
  const { BusinessRuleError } = require("../builders/errors/types");
  if (creating) return numbering.reserveUntil ? "reserved" : "issued";
  if (!["reserved","issued","void"].includes(prior))
    throw new BusinessRuleError("Backfill the number register before changing existing records.");
  if (prior === "void") {
    if (!archive && status !== numbering.voidOn)
      throw new BusinessRuleError("A void number cannot be reactivated.");
    return prior;
  }
  if (numbering.voidOn && status === numbering.voidOn) {
    if (!reason) throw new BusinessRuleError("A reason is required to void a number.");
    return "void";
  }
  return prior === "reserved" && status === numbering.reserveUntil ? "issued" : prior;
}

const { createHash } = require("node:crypto");
function numberKey(parts) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function series(moduleName, field, row, now) {
  const { ValidationError } = require("../builders/errors/types");
  const { format, scope, fiscalMonth } = field.numbering;
  const parts = { year: now.slice(0,4), month: now.slice(0,7),
    fiscalYear: Number(now.slice(0,4)) - (Number(now.slice(5,7)) < (fiscalMonth || 1) ? 1 : 0),
    scope: row[scope] };
  if (scope && (typeof parts.scope !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(parts.scope)))
    throw new ValidationError("Invalid sequence scope.", [field.name]);
  const pattern = format.replace(/\{(year|month|fiscalYear|scope)\}/g, (_, key) => parts[key]);
  return { pattern, key:numberKey([moduleName,field.name,pattern]) };
}

module.exports = { series, numberKey, tracked, transition, statusMetadata, reasonFor: metadata => reasons.get(metadata) };
