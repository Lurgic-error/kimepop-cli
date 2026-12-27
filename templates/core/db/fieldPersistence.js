// Server-owned fields and links use the same write boundary for single,
// bulk and authored use cases. Never let clients provide storage metadata.
const { AsyncLocalStorage } = require("node:async_hooks");
const { createCipheriv, createDecipheriv, randomBytes } = require("node:crypto");
const { hashPassword } = require("../iam/passwords");
const { AuthorizationError, ValidationError, BusinessRuleError, SystemError } = require("../builders/errors/types");
const { hasPermission } = require("../utils/authorize");
const { valid } = require("../utils/fieldValues");
const sql = require("./sql");

const principals = new AsyncLocalStorage();
// Looking up a linked row is a Find on the target. This matters on a
// self-reference, where the source and target share a repository. Keep the
// original grant for the write and restore it when the nested read ends.
function readReference(task) {
  const current = principals.getStore();
  const operation = current?.recordOperation;
  if (!operation || operation.action === "find") return task();
  return principals.run({
    ...current,
    recordOperation: Object.freeze({ ...operation, action: "find" }),
  }, task);
}
const privateKeys = new WeakMap();
let resolveFile;
function configureFileResolver(resolve, reader) {
  if (typeof resolve !== "function") throw new TypeError("A file metadata resolver is required");
  resolveFile = resolve;
  require("./managedFiles").configure(reader);
}

function fieldKey() {
  const encoded = process.env.KIMEPOP_FIELD_KEY || "";
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded)
    throw new SystemError("Set KIMEPOP_FIELD_KEY to a base64-encoded 32-byte key.");
  return key;
}
function context(module, id, name) {
  if (!module || !id || !name) throw new SystemError("Missing field binding.");
  return Buffer.from(JSON.stringify([module, id, name]));
}
function encrypt(value, module, id, name) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", fieldKey(), iv);
  cipher.setAAD(context(module, id, name));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return "aes-gcm:1:" + Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}
// Only call from an explicitly authorized private use case. Generic repositories
// and event payloads never return either ciphertext or plaintext.
function decryptField(stored, module, id, name) {
  if (!stored.startsWith("aes-gcm:1:")) throw new SystemError("Unknown encrypted field version.");
  const data = Buffer.from(stored.slice(10), "base64");
  const decipher = createDecipheriv("aes-256-gcm", fieldKey(), data.subarray(0,12));
  decipher.setAAD(context(module, id, name));
  decipher.setAuthTag(data.subarray(12,28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
}

async function nextNumber(model, spec, field, row, session) {
  const { width, start } = field.numbering;
  const { pattern, key } = require("../utils/numbering").series(spec.module, field, row, new Date().toISOString());
  const tracked = require("../utils/numbering").tracked(field.numbering);
  const first = start || 1;
  let n;
  if (sql.ready()) {
    n = await sql.nextNumber(key, tracked ? first : undefined);
    if (!tracked) n = n - 1 + first;
  } else {
    const counter = await model.db.collection("_kp_sequences").findOneAndUpdate(
      { _id:key }, { $inc:{ value:1 }, ...(tracked && { $setOnInsert:{ start:first } }) },
      { upsert:true, returnDocument:"after", includeResultMetadata:false, session }
    );
    n = counter.value - 1 + (counter.start ?? first);
  }
  if (!Number.isSafeInteger(n)) throw new SystemError("Sequence limit exceeded.");
  return pattern.replace("{number}", String(n).padStart(width || 0, "0"));
}

// A link and its target live in different collections. Snapshot reads on
// their own let a concurrent link creation and target removal both commit.
// Contend on one document per declared target model in this service DB.
// A transaction retry must repeat the authorized read and the reverse check.
async function serializeTarget(model, target, session) {
  if (!target || !model.schema?.$kimepopJournal || !session)
    throw new SystemError("A target check requires an audited transaction.");
  if (sql.ready()) {
    // The SQL adapter already takes its writer lock before reading.
    return sql.transaction(tx => {
      if (tx !== session) throw new SystemError("Unbound target transaction.");
    });
  }
  if (!session.inTransaction?.() || session.client !== model.db.getClient())
    throw new SystemError("Unbound target transaction.");
  await model.db.collection("_kp_polymorphic_locks")
    .updateOne({ _id: target }, { $inc: { revision: 1 } }, { upsert: true, session });
}

async function checkLink(spec, field, value, id, creating, model, session) {
  const principal = principals.getStore();
  const denied = () => { throw new AuthorizationError("Record or file is unavailable."); };
  if (!principal?.actor?.userId) denied();
  if (field.type === "polymorphicRef" || field.authorizeLink) {
    const target = spec.targets[value.module];
    if (!target || !hasPermission(principal.permissions, target.read)) denied();
    if (field.authorizeLink && (principal.workflowPrincipal?.type === "service" ||
        principal.actor.userId.startsWith("service:")) && !principal.permissions.includes(target.read)) denied();
    await serializeTarget(model, target.model, session);
    try {
      const record = await readReference(() => target.find({ actor:principal.actor, [target.idField]:value.id }));
      if (!record || record.isArchived || (field.authorizeLink && record[target.idField] !== value.id)) denied();
    } catch { denied(); }
    return;
  }
  if (creating || !resolveFile || !hasPermission(principal.permissions, spec.read)) denied();
  // A resolver must enforce file access for this actor and record. Its data
  // comes from trusted storage, never from the submitted document.
  const fileId = field.type === "document" ? value.fileId : value;
  const file = await resolveFile({ ...principal, module:spec.module, recordId:id, fileId });
  if (!file || file.fileId !== fileId || (field.type === "image" && !file.mimeType?.startsWith("image/")) ||
      (field.type === "document" && file.sha256 !== value.sha256)) denied();
}

// A read projection belongs to one authenticated operation. Only the exact
// rows returned after the record policy passes are eligible. Copies, lookups,
// audit records, write results and events retain the public shape.
function createFieldView({ entity, list }, grants) {
  const values = new WeakMap();
  const present = row => values.has(row) ? { ...row, ...values.get(row) } : row;
  return {
    remember(spec, fields, row, result) {
      if (spec.entity !== entity) return;
      const view = {};
      for (const field of fields) {
        const value = row[field.name];
        if (typeof value !== "string" || (list && !field.inList)) continue;
        if (field.readPermission && grants.includes(field.readPermission)) view[field.name] = value;
        else if (field.mask) {
          const chars = field.mask === "last4" ? Array.from(value) : [];
          view[field.name] = "****" + (chars.length > 4 ? chars.slice(-4).join("") : "");
        }
      }
      values.set(result, view);
    },
    present: data => list ? Array.isArray(data) ? data.map(present) : data : present(data),
  };
}

function assertFieldWrite(principal, permission) {
  if (!principal?.id || !permission || !Array.isArray(principal.grants) ||
      !principal.grants.includes(permission))
    throw new AuthorizationError("Missing permission to change a restricted field.");
}

// Bulk update uses one write per item. Check grants during validation of
// the whole batch before the first item can commit. Direct repository use
// still enforces the same grant independently at persistence.
function checkRequestFields(input, permissions) {
  const context = principals.getStore();
  if (!context || !input) return;
  for (const [name, permission] of Object.entries(permissions))
    if (Object.hasOwn(input, name)) assertFieldWrite(context.workflowPrincipal, permission);
}

// The generator accepts only exact scalar equality tests against declared
// public booleans or enums. A missing or projected-out dependency never
// satisfies a condition, including a condition that expects false.
function matchesCondition(clause, row) {
  return Object.entries(clause).every(([key,value]) => Object.hasOwn(row,key) && row[key] === value);
}
function validateConditions(rules, previous, changes) {
  const current = previous ? { ...previous, ...changes } : changes;
  for (const { name, requiredWhen, mutableWhen } of rules) {
    if (requiredWhen && matchesCondition(requiredWhen, current) &&
        (current[name] == null || current[name] === ""))
      throw new ValidationError(name + " is required.", [name]);
    if (mutableWhen && previous && (previous[name] ?? null) !== (current[name] ?? null) &&
        (!matchesCondition(mutableWhen, previous) || !matchesCondition(mutableWhen, current)))
      throw new ValidationError(name + " cannot be changed.", [name]);
  }
}

function bindFields(model) {
  const spec = model.schema?.$kimepop;
  if (!spec) return null;
  require("./managedFiles").bind(spec,model.modelName);
  const register = require("./numberRegister").bindRegister(model, spec);
  const restricted = spec.fields.filter(f => f.classification);
  const hidden = spec.fields.filter(f => f.classification || ["secret","encrypted"].includes(f.type)).map(f => f.name);
  const conditional = (spec.conditions || []).filter(f => f.visibleWhen);
  const privateChanges = [...hidden, ...conditional.map(f=>f.name)];
  function publicRow(row) {
    if (!row || !privateChanges.length) return row;
    const copy = { ...row };
    for (const key of hidden) delete copy[key];
    for (const f of conditional) if (!matchesCondition(f.visibleWhen, row)) delete copy[f.name];
    if (restricted.length) principals.getStore()?.fieldView?.remember(spec, restricted, row, copy);
    privateKeys.set(copy, privateChanges);
    return copy;
  }
  async function prepare(data, id, creating, session) {
    const row = { ...data };
    for (const field of spec.fields) {
      const { name, type, required } = field;
      const value = row[name];
      if (field.authorizeLink) {
        if (!creating) {
          if (Object.hasOwn(row, name)) throw new ValidationError(name + " cannot be reassigned.", [name]);
          continue;
        }
        if (typeof value !== "string" || !value.trim()) throw new ValidationError(name + " is required.", [name]);
        await checkLink(spec, field, { module: field.targets[0], id: value }, id, true, model, session);
        continue;
      }
      if (field.classification) {
        if (Object.hasOwn(row, name))
          assertFieldWrite(principals.getStore()?.workflowPrincipal, field.writePermission);
        if (required && (creating || Object.hasOwn(row, name)) && (value == null || value === ""))
          throw new ValidationError(name + " is required.", [name]);
        if (value != null && typeof value !== "string") throw new ValidationError("Invalid field.", [name]);
        continue;
      }
      if (type === "sequence") {
        if (!creating) delete row[name];
        continue;
      }
      if (value == null) {
        if (required && (creating || Object.hasOwn(row,name))) throw new ValidationError(name + " is required.", [name]);
        continue;
      }
      if (!valid(field,value)) throw new ValidationError("Invalid " + type + ".", [name]);
      if (type === "secret") {
        try { row[name] = await hashPassword(value); }
        catch { throw new ValidationError("Invalid secret.", [name]); }
      } else if (type === "encrypted") row[name] = encrypt(value,spec.module,id,name);
      else await checkLink(spec,field,value,id,creating,model,session);
    }
    if (creating) for (const f of spec.fields) {
      if (f.type === "sequence") row[f.name] = await nextNumber(model,spec,f,row,session);
    }
    if (creating && register) await register.apply(row, id, null, session);
    if (creating && spec.conditions) validateConditions(spec.conditions, null, row);
    return row;
  }
  const checkConditions = spec.conditions && ((prior, changes) => validateConditions(spec.conditions, prior, changes));
  return { prepare, publicRow, register, checkConditions };
}

function publicChanges(entity, changes) {
  const hidden = privateKeys.get(entity);
  if (!hidden || !changes) return changes;
  return Object.fromEntries(Object.entries(changes).filter(([key]) => !hidden.includes(key)));
}

// Consult the same project models on MongoDB and SQL. Do not disclose the
// referencing records or their count to the principal operating on a target.
async function guardReferences(model, ids, session, archive = false) {
  let serialized = false;
  for (const other of Object.values(model.db?.models || {})) {
    for (const link of other.schema?.$kimepopRecordScope?.links || []) {
      if (link.model === model.modelName)
        await require("./recordScope").assertDetached(sql.modelFor(other), link, ids, archive, session);
    }
    const spec = other.schema?.$kimepop;
    for (const f of spec?.fields || []) {
      for (const target of f.targets || []) {
        if (spec.targets[target]?.model !== model.modelName) continue;
        if (!serialized) {
          await serializeTarget(model, model.modelName, session);
          serialized = true;
        }
        const filter = f.authorizeLink
          ? { [f.name]: { $in: ids }, ...(archive ? { isArchived: { $ne: true } } : {}) }
          : { [f.name+".module"]:target, [f.name+".id"]:{ $in:ids } };
        if (await sql.modelFor(other).exists(filter).session(session ?? null).exec())
          throw new BusinessRuleError("Record still has dependent references.");
      }
    }
  }
}
module.exports = { principals, readReference, configureFileResolver, decryptField, bindFields, publicChanges, guardReferences, createFieldView, checkRequestFields };
module.exports.supportsPolymorphicTransactions = true;
module.exports.supportsJunctions = true;
module.exports.supportsFieldConditions = true;
