const { UserError } = require("../utils/project");

// Only present metadata the compiler can attach to one operation. Do not
// pass through extra properties that could override labels or risk scope.
const operationKeys = new Set([
  "sql",
  "operation",
  "module",
  "table",
  "object",
  "expression",
  "predicate",
  "unique",
  "fields",
  "origin",
  "dependsOn",
]);
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
function validOperation(op) {
  return (
    nonempty(op?.sql) &&
    nonempty(op.operation) &&
    ["declared", "generated"].includes(op.origin) &&
    Object.keys(op).every((key) => operationKeys.has(key)) &&
    ["module", "table", "object", "expression", "predicate"].every(
      (key) => op[key] === undefined || nonempty(op[key]),
    ) &&
    (op.unique === undefined || typeof op.unique === "boolean") &&
    (op.dependsOn === undefined || (Array.isArray(op.dependsOn) && op.dependsOn.every(nonempty))) &&
    (op.fields === undefined ||
      (Array.isArray(op.fields) &&
        op.fields.every(
          (column) =>
            nonempty(column?.name) &&
            [undefined, "ASC", "DESC"].includes(column.direction) &&
            Object.keys(column).every((key) => key === "name" || key === "direction"),
        )))
  );
}

function parseReport(raw, design) {
  const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
  let report;
  try {
    report = JSON.parse(raw);
  } catch {
    // Some older document CLIs silently ignored --json. Their stdout
    // cannot establish a clean baseline and may contain private values.
    throw new UserError(
      "Cannot read the migration report. Update the project CLI and review the changes again.",
    );
  }
  if (
    report?.service !== design.name ||
    report.driver !== driver ||
    report.sourceOnly !== true ||
    (report.baseline !== undefined &&
      !(typeof report.baseline === "string" && /^\d{6}-[a-z][a-z0-9-]{0,63}\.json$/.test(report.baseline))) ||
    !Array.isArray(report.operations) ||
    !report.operations.every(validOperation)
  )
    throw new UserError("The migration report does not match the selected service.");
  return {
    changes: report.operations.map((row) => row.sql),
    operations: report.operations,
    baseline: report.baseline,
  };
}

module.exports = { parseReport };
