// A reviewed command reuses the generated controller, including its normal
// validators and single-record policies. Keep the version out of editable
// fields and bind it to the exact ID at the repository boundary.
const { AsyncLocalStorage } = require("node:async_hooks");
const { ValidationError, BusinessRuleError, SystemError } = require("../builders/errors/types");
const sql = require("./sql");
const publications = new AsyncLocalStorage();

function defer(emit) {
  const queue = publications.getStore();
  if (!queue) return false;
  queue.push(emit);
  return true;
}

function check(ok) {
  if (!ok) throw new ValidationError("Check the selected records, versions and action.", ["queryBatch"]);
}

function review(body, { idField, action }) {
  if (!sql.ready() || sql.inTransaction())
    throw new BusinessRuleError("Reviewed selections require a service-owned SQL transaction.");
  const { op, queryBatch } = body;
  check(op === action && ["update", "archive", "restore", "delete"].includes(op));
  check(Array.isArray(queryBatch) && queryBatch.length && queryBatch.length <= 100);
  const versions = new Map();
  const items = [];
  for (const row of queryBatch) {
    check(row && Object.getPrototypeOf(row) === Object.prototype);
    const { version, ...item } = row;
    const id = item[idField];
    check(typeof id === "string" && id && id === id.trim() && !versions.has(id));
    check(Number.isSafeInteger(version) && version > 0);
    const keys = Object.keys(item).filter((k) => k !== idField);
    check(op === "update" ? keys.length : !keys.length);
    for (const key of keys) {
      const value = item[key];
      check(/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key) && !(key in Object.prototype));
      check(
        ![
          "status",
          "metadata",
          "isArchived",
          "createdAt",
          "updatedAt",
          "createdBy",
          "updatedBy",
          "archivedBy",
          "archivedAt",
        ].includes(key),
      );
      check(
        value === null || typeof value === "boolean" || typeof value === "string" || Number.isFinite(value),
      );
    }
    versions.set(id, { version, keys });
    items.push(item);
  }
  const ids = [...versions.keys()];
  // Authored controllers may reorder or consume their input. Preserve the
  // reviewed identities separately for the commit check.
  const input = op === "update" ? { items } : { ids: [...ids] };
  if (op === "archive" || op === "delete") {
    check(Object.keys(body).length === 3 && typeof body.reason === "string");
    input.reason = body.reason.trim();
    check(input.reason && [...input.reason].length <= 1000);
  } else check(Object.keys(body).length === 2);

  const checked = new Set();
  function version(id, fields, spec) {
    check(versions.has(id) && !checked.has(id));
    const { version, keys } = versions.get(id);
    // Reject any submitted field silently stripped by a validator.
    if (op === "update") {
      check(keys.every((key) => fields?.includes(key)));
      check(
        !spec?.fields?.some(
          (f) => keys.includes(f.name) && (f.classification || ["secret", "encrypted"].includes(f.type)),
        ),
      );
      check(!spec?.conditions?.some((f) => keys.includes(f.name) && f.visibleWhen));
    }
    checked.add(id);
    return version;
  }

  async function execute(work) {
    const queue = [];
    const cancelled = new Error();
    let response;
    try {
      await sql.transaction(() =>
        publications.run(queue, async () => {
          response = await work();
          // Controllers map application errors to ordinary response objects.
          // Throw through the SQL boundary before returning that response.
          if (!(response?.statusCode >= 200 && response.statusCode < 300)) throw cancelled;
          const data = response.body?.data;
          const complete =
            op === "delete"
              ? data?.deleted === true && data.deletedCount === ids.length
              : Array.isArray(data) &&
                data.length === ids.length &&
                ids.every(
                  (id, i) => data[i]?.[idField] === id && data[i]?.version === versions.get(id).version + 1,
                );
          if (checked.size !== ids.length || !complete)
            throw new SystemError("Could not confirm every reviewed change.");
        }),
      );
    } catch (error) {
      if (error !== cancelled) throw error;
      return response;
    }
    for (const publish of queue) {
      try {
        publish();
      } catch {
        /* best effort after durable commit */
      }
    }
    return response;
  }

  return Object.freeze({ input, version, execute });
}

module.exports = { review, defer };
