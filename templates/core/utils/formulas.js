// Decimal expressions operate on signed integer coefficients. The only
// rounding is the declared rounding step at each output field.
function operand(value) {
  if (typeof value === "number" && Number.isSafeInteger(value)) return [BigInt(value), 0];
  if (typeof value !== "string" || value.length > 40 || !/^-?\d+(\.\d+)?$/.test(value))
    throw Error("Invalid operand");
  return [BigInt(value.replace(".", "")), value.split(".")[1]?.length || 0];
}
const pow = (places) => 10n ** BigInt(places);
const only = (value, keys) =>
  !!value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).every((key) => keys.includes(key));
const threshold = (value) =>
  typeof value === "string" && /^(0|[1-9][0-9]{0,17})(\.[0-9]{1,8})?$/.test(value);

function validOrigin(rate) {
  const cited = (value) => typeof value === "string" && /^[\p{L}\p{N}][\p{L}\p{N} ._()/\-]{0,95}$/u.test(value);
  if (rate.origin === "external") return cited(rate.authority) && cited(rate.reference);
  return (rate.origin === undefined || rate.origin === "fictional") &&
    rate.authority === undefined && rate.reference === undefined;
}

// The compiler and runtime both validate the declared schedule. Stored
// policies may predate a change to the currently generated field rules.
function validRate(rate) {
  if (!only(rate, ["currency", "unit", "effective", "bands", "tolerance", "origin", "authority", "reference"]) || !validOrigin(rate) ||
      !["USD", "EUR", "GBP", "KES", "TZS", "UGX"].includes(rate.currency) ||
      !["item", "hour", "kg", "request", "worker"].includes(rate.unit) ||
      !require("./fieldValues").valid({ type: "dateOnly" }, rate.effective) ||
      rate.effective.startsWith("0000") ||
      !Array.isArray(rate.bands) || !rate.bands.length || rate.bands.length > 24 ||
      (rate.tolerance !== undefined && !threshold(rate.tolerance))) return false;
  let previous = -1n;
  for (const band of rate.bands) {
    if (!only(band, ["from", "bps"]) || !threshold(band.from) ||
        !Number.isInteger(band.bps) || band.bps < 0 || band.bps > 10000) return false;
    const [n, s] = operand(band.from);
    const minimum = n * pow(8 - s);
    if (minimum <= previous || (previous < 0n && minimum !== 0n)) return false;
    previous = minimum;
  }
  return true;
}

function pricingInstant(value) {
  const stamp = value instanceof Date ? value.toISOString() : value;
  if (!require("./fieldValues").valid({ type: "timestamp" }, stamp)) throw Error("Invalid pricing instant");
  return new Date(stamp).toISOString();
}

function tierCharge(row, { args, rate, scale, rounding }) {
  const [amount, currency, unit, declared] = args.map((key) => row[key]);
  if (!validRate(rate) || args.length !== (rate.tolerance === undefined ? 3 : 4) ||
      currency !== rate.currency || unit !== rate.unit || typeof amount !== "string" ||
      pricingInstant(row.createdAt).slice(0, 10) < rate.effective) throw Error("Invalid rate terms");
  const [n, s] = operand(amount);
  if (n < 0n) throw Error("Negative amount");
  let points = 0;
  // Inclusive lower bounds apply a single rate to the entire amount.
  for (const band of rate.bands) {
    const [minimum, places] = operand(band.from);
    if (minimum * pow(s) > n * pow(places)) break;
    points = band.bps;
  }
  const result = format(n * BigInt(points), pow(s) * 10000n, scale, rounding);
  if (rate.tolerance !== undefined) {
    if (typeof declared !== "string") throw Error("Missing declared charge");
    const [d, ds] = operand(declared), [r, rs] = operand(result), [limit, ls] = operand(rate.tolerance);
    const precision = Math.max(ds, rs, ls);
    const delta = d * pow(precision - ds) - r * pow(precision - rs);
    if (d < 0n || (delta < 0n ? -delta : delta) > limit * pow(precision - ls))
      throw Error("Charge outside tolerance");
  }
  return result;
}

function effectiveRule(row, rule) {
  const prior = row.metadata?.calculations?.[rule.name];
  if (!prior && rule.op === "tierCharge" &&
      (row[rule.name] != null || row.metadata?.formulaVersions?.[rule.name] !== undefined))
    throw Error("Missing prior charge");
  if (!prior || (rule.op !== "tierCharge" && prior.op !== "tierCharge" && prior.ratePolicy === undefined)) return rule;
  const policy = prior.ratePolicy;
  const sameArgs = (args) => Array.isArray(args) && args.length === rule.args.length &&
    args.every((arg, i) => arg === rule.args[i]);
  if (!only(prior, ["op", "args", "rounding", "version", "ratePolicy", "pricedAt", "scale", "result"]) ||
      !only(policy, ["op", "args", "rounding", "version", "rate"]) ||
      rule.op !== "tierCharge" || policy.op !== rule.op || prior.op !== rule.op ||
      !sameArgs(policy.args) || !sameArgs(prior.args) || prior.scale !== rule.scale ||
      !Number.isSafeInteger(policy.version) || policy.version < 1 || policy.version > rule.version ||
      policy.version !== prior.version || policy.version !== row.metadata?.formulaVersions?.[rule.name] ||
      !["exact", "truncate", "halfEven", "halfUp"].includes(policy.rounding) ||
      prior.rounding !== policy.rounding || prior.pricedAt !== pricingInstant(row.createdAt))
    throw Error("Invalid prior charge");
  return { ...rule, ...policy };
}
function format(top, bottom, scale, rounding) {
  if (!bottom) throw Error("Division by zero");
  const negative = top < 0n !== bottom < 0n;
  top = (top < 0n ? -top : top) * pow(scale);
  bottom = bottom < 0n ? -bottom : bottom;
  let units = top / bottom;
  const remainder = top % bottom;
  if (remainder) {
    if (!rounding || rounding === "exact") throw Error("Rounding required");
    if (rounding === "halfEven" || rounding === "halfUp") {
      const delta = remainder * 2n - bottom;
      if (delta > 0n || (delta === 0n && (rounding === "halfUp" || units % 2n === 1n))) units++;
    }
  }
  const digits = String(units).padStart(scale + 1, "0");
  return (
    (negative && units ? "-" : "") + (scale ? digits.slice(0, -scale) + "." + digits.slice(-scale) : digits)
  );
}
function evaluate(row, rule) {
  const { op, args, scale, rounding } = rule;
  if (op === "tierCharge") return tierCharge(row, rule);
  const [first, second, third] = args.map((name) => row[name]);
  if (op === "countShare") {
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(second) || second <= 0 || first < 0 || first > second)
      throw Error("Invalid counts");
    return format(BigInt(first) * 10000n, BigInt(second), scale, rounding);
  }
  if (op === "addDays") {
    if (
      typeof first !== "string" ||
      !/^\d{4}-\d\d-\d\d$/.test(first) ||
      !Number.isSafeInteger(second) ||
      Math.abs(second) > 3652058
    )
      throw Error("Invalid date");
    const date = new Date(first + "T00:00:00Z");
    if (date.toISOString().slice(0, 10) !== first) throw Error("Invalid date");
    date.setUTCDate(date.getUTCDate() + second);
    if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) throw Error("Invalid date");
    return date.toISOString().slice(0, 10);
  }
  if (op === "sum") {
    if (!Array.isArray(first) || first.length > 10000) throw Error("Invalid list");
    let value = 0n,
      places = 0;
    for (const item of first) {
      const [n, s] = operand(item);
      const target = Math.max(s, places);
      value = value * pow(target - places) + n * pow(target - s);
      places = target;
    }
    return format(value, pow(places), scale, rounding);
  }
  if (op === "if") {
    if (typeof first !== "boolean") throw Error("Expected a condition");
    const [n, s] = operand(first ? second : third);
    return format(n, pow(s), scale, rounding);
  }
  const [a, x] = operand(first),
    [b, y] = operand(second);
  switch (op) {
    case "add":
      return format(a * pow(y) + b * pow(x), pow(x + y), scale, rounding);
    case "subtract":
      return format(a * pow(y) - b * pow(x), pow(x + y), scale, rounding);
    case "multiply":
      return format(a * b, pow(x + y), scale, rounding);
    case "basisPoints":
      return format(a * pow(y) * 10000n, b * pow(x), scale, rounding);
    case "divide":
      return format(a * pow(y), b * pow(x), scale, rounding);
    default:
      throw Error("Unknown formula");
  }
}
function calculate(props, rules, ValidationError) {
  const formulaVersions = {},
    calculations = {};
  for (const rule of rules) {
    const { name } = rule;
    try {
      const current = effectiveRule(props, rule);
      const { op, args, version, rounding, scale, rate } = current;
      props[name] = evaluate(props, current);
      formulaVersions[name] = version;
      calculations[name] = { op, args, version, rounding, scale, result: props[name] };
      if (op === "tierCharge") {
        calculations[name].ratePolicy = { op, args, version, rounding, rate };
        calculations[name].pricedAt = pricingInstant(props.createdAt);
      }
    } catch {
      throw new ValidationError("Cannot calculate " + name + ". Check the operands and rounding.", [name]);
    }
  }
  // Rebind only this command's private reason when copying metadata. A
  // prior record's lastStatusReason is never proof for the next write.
  const { statusMetadata, reasonFor } = require("./numbering");
  props.metadata = statusMetadata({ ...props.metadata, formulaVersions, calculations }, reasonFor(props.metadata));
}
module.exports = { calculate, validRate, supportsRateCalculations: true };
