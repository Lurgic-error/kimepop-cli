/* kimepop:generated — do not edit.
   Derived from task.spec.js. Re-run `kimepop generate` after changing it. */

const {
  baseFields,
  baseSchemaOptions,
  applyBaseIndexes,
} = require("../../../core/schemas");

const taskFields = {
  ...baseFields({
    idField: "taskId",
    statuses: null,
    initialStatus: null,
  }),

  /* ---------- domain fields ---------- */
  title: { type: String, required: true, trim: true },
  project: { type: String, required: true, trim: true },
  milestone: { type: String, trim: true },
};

/** Applies the §7.6 index set plus every index declared in the spec. */
function applyTaskIndexes(schema) {
  applyBaseIndexes(schema, { hasStatus: false });

  return schema;
}

module.exports = {
  taskFields,
  applyTaskIndexes,
  taskSchemaOptions: baseSchemaOptions,
};
