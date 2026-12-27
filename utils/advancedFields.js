const { SpecError } = require("./specError");
const { decimalPattern, valid, formats } = require("../templates/core/utils/fieldValues");

const exact = ["decimal", "percentage", "money", "quantity"];
const managed = ["file", "image", "document"];
const protectedTypes = ["secret", "encrypted"];
const structured = ["money", "quantity", "dateRange", "address", "coordinates",
  "localizedText", "geometry", "document", "polymorphicRef"];
const examples = {
  decimal: "1", money: {}, quantity: {}, percentage: "1", currency: "TZS",
  bigInteger: "9007199254740993", uuid: "f34fc065-f147-4d38-b92f-308bdb020aaf",
  ulid: "01ARZ3NDEKTSV4RRFFQ69G5FAV", dateOnly: "2026-05-01", timeOnly: "09:30:00",
  timestamp: "2026-05-01T09:30:00Z", duration: "1h30m", dateRange: { start: "2026-05-01", end: "2026-05-02" },
  phone: "+255700000000", url: "https://example.org", country: "TZ",
  address: { country: "TZ", city: "Arusha", line1: "Example Street" },
  coordinates: { latitude: -6, longitude: 35 }, localizedText: { sw: "Kitabu", en: "Book" },
  geometry: { type: "Point", coordinates: [35, -6] }, file: "file-id", image: "image-id",
  document: { fileId: "file-id", sha256: "a".repeat(64) }, polymorphicRef: {},
  richText: "<p>Example</p>", secret: undefined, encrypted: undefined, sequence: "1",
};
const types = Object.fromEntries(Object.keys(examples).map(type => {
  const object = structured.includes(type);
  const format = { dateOnly: "date", timestamp: "date-time", url: "uri", uuid: "uuid" }[type];
  return [type, { mongoose: object ? "Schema.Types.Mixed" : "String",
    js: object ? "object" : "string", openapi: { type: object ? "object" : "string", ...(format && { format }) } }];
}));

function shorthand(field, args) {
  if (field.type === "sequence") {
    const numbering = { format: "{number}", start: 1 };
    for (const part of args ? args.split(",") : []) {
      const token = part.trim();
      const match = /^(reserveUntil|voidOn):([a-zA-Z][a-zA-Z0-9_]*)$/.exec(token);
      if (token === "gapless" && !numbering.gapless) numbering.gapless = true;
      else if (match && !numbering[match[1]]) numbering[match[1]] = match[2];
      else throw new SpecError("Use sequence(gapless,reserveUntil:approved,voidOn:cancelled) with distinct options.");
    }
    field.numbering = numbering;
  } else if (exact.includes(field.type)) {
    if (!/^\s*\d{1,2}\s*,\s*\d{1,2}\s*$/.test(args || "")) throw new SpecError("Expected (precision,scale).");
    [field.precision, field.scale] = args.split(",").map(Number);
    checkPrecision(field);
  } else if (field.type === "polymorphicRef") {
    field.targets = (args || "").split(",").map(s => s.trim());
    checkTargets(field);
  } else if (args !== undefined) throw new SpecError(field.type + " does not take arguments.");
}
function checkPrecision({precision, scale}) {
  if (!Number.isInteger(precision) || precision < 1 || precision > 38 ||
      !Number.isInteger(scale) || scale < 0 || scale >= precision)
    throw new SpecError("Use precision 1–38 and scale from zero to precision minus one.");
}
function checkTargets({targets}) {
  if (!Array.isArray(targets) || !targets.length || targets.length !== new Set(targets).size ||
      targets.some(t => typeof t !== "string" || !/^[A-Za-z][A-Za-z0-9]*(\/[A-Za-z][A-Za-z0-9]*)*$/.test(t)))
    throw new SpecError("polymorphicRef requires distinct target modules.");
}

function options(field, depth) {
  const {type} = field;
  const fail = message => { throw new SpecError(type + " " + message); };
  const result = {};
  if (field.array && [...managed, ...protectedTypes, "polymorphicRef", "sequence"].includes(type)) fail("must be scalar.");
  if (depth && [...managed, ...protectedTypes, "polymorphicRef", "sequence"].includes(type)) fail("cannot be nested.");
  if (managed.includes(type) && (field.required || field.immutable || field.default !== undefined)) fail("must be optional and editable.");
  if ([...managed, ...protectedTypes, "polymorphicRef", "sequence"].includes(type) && (field.inputOnly || field.internal)) fail("cannot be internal or inputOnly.");
  if (protectedTypes.includes(type) && (field.index || field.unique || field.searchable || field.filterable || field.trim ||
      field.lowercase || field.pattern || ["default","example","minLength","maxLength"].some(k => field[k] !== undefined)))
    fail("cannot be indexed, normalized or assigned an example or default.");
  if (exact.includes(type)) {
    result.precision = field.precision;
    result.scale = field.scale ?? 0;
    checkPrecision(result);
    for (const key of ["min","max"]) {
      const value = field[key + "Exact"] ?? field[key];
      if (value === undefined) continue;
      if (!valid({ ...result, type: "decimal" }, value)) fail("requires an exact decimal bound.");
      result[key + "Exact"] = value;
    }
    if (result.minExact && result.maxExact && BigInt(result.minExact.replace(".", "")) > BigInt(result.maxExact.replace(".", "")))
      fail("minimum exceeds maximum.");
  } else if (field.precision != null || field.scale != null || field.minExact != null || field.maxExact != null) fail("cannot use decimal options.");
  for (const key of ["currencies","units"]) {
    const values = field[key];
    if (values === undefined) continue;
    const currency = key === "currencies";
    if (!(currency ? ["money","currency"].includes(type) : type === "quantity") || !Array.isArray(values) ||
        values.some(v => currency ? !valid({type:"currency"}, v) : typeof v !== "string" || !v.trim() || Buffer.byteLength(v) > 32))
      fail("has invalid " + key);
    result[key] = values;
  }
  if (type === "polymorphicRef") {
    checkTargets(field);
    result.targets = field.targets;
  } else if (field.targets) fail("cannot declare targets.");
  if (type === "sequence") {
    const n = { start: 1, format: "{number}", ...field.numbering };
    if ((n.gapless !== undefined && typeof n.gapless !== "boolean") ||
        [n.reserveUntil,n.voidOn].some(s => s !== undefined && (typeof s !== "string" || !s.trim())) ||
        (n.reserveUntil && n.reserveUntil === n.voidOn))
      fail("requires a boolean gapless option and distinct lifecycle statuses.");
    if (field.default !== undefined || typeof n.format !== "string" || n.format.length > 180 ||
        !/^[^{}]*\{number\}[^{}]*$/.test(n.format.replace(/\{(year|month|fiscalYear|scope)\}/g, "")) ||
        !Number.isSafeInteger(n.start) || n.start < 0 || !Number.isInteger(n.width ?? 0) || (n.width ?? 0) < 0 || n.width > 18 ||
        !Number.isInteger(n.fiscalMonth ?? 0) || (n.fiscalMonth ?? 0) < 0 || n.fiscalMonth > 12 ||
        Boolean(n.scope) !== n.format.includes("{scope}") || (n.scope && !/^[A-Za-z][A-Za-z0-9_]*$/.test(n.scope)) ||
        Object.keys(n).some(key => !["start","format","width","scope","fiscalMonth","gapless","reserveUntil","voidOn"].includes(key)))
      fail("requires a valid numbering format, scope, width and start.");
    result.numbering = n;
  } else if (field.numbering) fail("cannot declare numbering.");
  return result;
}

function example(f) {
  if (f.example !== undefined) return f.example;
  const currency = f.currencies?.[0] || "TZS";
  if (f.type === "currency") return currency;
  if (f.type === "polymorphicRef") return { module: f.targets[0], id: "example-id" };
  if (!exact.includes(f.type)) return examples[f.type];
  const value = f.minExact || f.maxExact || ("1" + (f.scale ? "." + "0".repeat(f.scale) : ""));
  if (f.type === "money") return { amount: value, currency };
  if (f.type === "quantity") return { value, unit: f.units?.[0] || "kg" };
  return value;
}
function serialize(f, dest) {
  for (const key of ["properties","precision","scale","targets","numbering","currencies","units","minExact","maxExact"]) {
    if (f[key] !== undefined) dest[key] = f[key];
  }
}
function descriptor(f) {
  const options = { type: f.type };
  serialize(f, options);
  return options;
}
module.exports = { types, exact, managed, protectedTypes, shorthand, options, example, serialize, descriptor, decimalPattern, formats };

function describe(field) {
  const {type} = field;
  const string = { type:"string" };
  const date = { ...string, format:"date" };
  const code = { ...string, pattern:"^[A-Z]{3}$", ...(field.currencies?.length && {enum:field.currencies}) };
  const object = (properties, required = Object.keys(properties)) => ({
    type:"object", properties, required, additionalProperties:false,
  });
  const number = maximum => ({ type:"number", minimum:-maximum, maximum });
  if (exact.includes(type)) {
    const value = { ...string, pattern:decimalPattern(field), "x-precision":field.precision, "x-scale":field.scale };
    if (type === "money") return object({amount:value,currency:code});
    if (type === "quantity") return object({value,unit:{ ...string, maxLength:32, ...(field.units?.length && {enum:field.units}) }});
    if (type === "percentage") value.description = "Exact decimal from 0 to 100.";
    return value;
  }
  if (Object.hasOwn(formats,type)) return { pattern:formats[type].source };
  switch (type) {
    case "sequence": return { readOnly:true };
    case "secret": case "encrypted": return { writeOnly:true,format:"password" };
    case "dateRange": return object({start:date,end:date});
    case "currency": return code;
    case "country": return { pattern:"^[A-Z]{2}$" };
    case "coordinates": return object({latitude:number(90),longitude:number(180)});
    case "address": return object({country:string,line1:string,line2:string,city:string,region:string,postalCode:string},["country","line1","city"]);
    case "localizedText": return { additionalProperties:string, minProperties:1 };
    case "geometry": return object({type:{...string,enum:["Point","LineString","Polygon"]},coordinates:{type:"array",items:{}}});
    case "polymorphicRef": return object({module:{...string,enum:field.targets},id:string});
    case "document": return object({fileId:string,sha256:{...string,pattern:"^[a-f0-9]{64}$"}});
    default: return {};
  }
}
module.exports.describe = describe;
