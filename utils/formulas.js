const { SpecError } = require("./specError");
const { validRate } = require("../templates/core/utils/formulas");

// Specs are also loaded directly by the CLI. Validate them independently of
// the visual designer before serializing the bounded dependency graph.
module.exports = function compileFormulas(fields, rawFields = {}) {
  const byName = new Map(fields.map((f) => [f.name, f]));
  const result = [],
    done = new Set(),
    visiting = new Set();
  function visit(field) {
    if (!field.computed || done.has(field.name)) return;
    const fail = () => {
      throw new SpecError("Invalid formula or cycle at " + field.name + ".");
    };
    if (visiting.has(field.name) || visiting.size + done.size >= 64) fail();
    const { op, args, version, rounding = "exact", rate } = field.computed;
    const tier = op === "tierCharge";
    const arity = {
      add: 2, subtract: 2, multiply: 2, divide: 2, basisPoints: 2, sum: 1, if: 3, addDays: 2,
      countShare: 2, tierCharge: rate?.tolerance === undefined ? 3 : 4,
    };
    if (
      !Object.hasOwn(arity, op) ||
      !Array.isArray(args) ||
      args.length !== arity[op] ||
      Object.keys(field.computed).some((key) => !["op", "args", "version", "rounding"].includes(key) &&
        !(tier && key === "rate")) ||
      (tier && (!validRate(rate) || args[1] === args[2] || args[0] === args[3])) ||
      !Number.isSafeInteger(version) ||
      version < 1 ||
      !["exact", "truncate", "halfEven", "halfUp"].includes(rounding) ||
      field.inputOnly ||
      field.internal ||
      field.immutable ||
      field.array ||
      field.default !== undefined ||
      field.type !== (op === "addDays" ? "dateOnly" : "decimal")
    )
      fail();
    visiting.add(field.name);
    args.forEach((name, i) => {
      const dep = byName.get(name);
      const allowed = tier
        ? (i === 1 || i === 2 ? ["string", "enum"] : ["decimal"])
        : op === "countShare" ? ["integer"] : op === "addDays"
          ? [i ? "integer" : "dateOnly"]
          : op === "if" && !i
            ? ["boolean"]
            : ["decimal", "percentage", "integer"];
      if (
        !dep ||
        dep.visibleWhen ||
        dep.internal ||
        dep.inputOnly ||
        dep.copyOf ||
        (tier && dep.computed) ||
        ((tier || op === "countShare") && (dep.classification || rawFields[name]?.visibleWhen ||
          rawFields[name]?.sensitive || rawFields[name]?.readPermission || rawFields[name]?.writePermission)) ||
        dep.array !== (op === "sum") ||
        !allowed.includes(dep.type)
      )
        fail();
      visit(dep);
    });
    visiting.delete(field.name);
    done.add(field.name);
    result.push({ name: field.name, op, args, version, rounding, scale: field.scale || 0, ...(tier && { rate }) });
  }
  fields.forEach(visit);
  return result;
};
