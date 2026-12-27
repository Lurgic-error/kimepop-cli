// This narrower profile is shared by the file picker and the local console.
// The compiler still validates the original JSON bytes. Never fetch a URL,
// load a companion file, or send an example to the compiler.
import { readComparisonJSON } from "./api-diff.mjs";

export const contractLimit = 256 * 1024;
export const contractOutput = 2 << 20;
export const structureHint =
  "Use a public structural contract. Remove examples, defaults, sensitive fields, servers and external references.";
const encoder = new TextEncoder();
const protectedName =
  /(?:secret|password|passwd|credential|token|cookie|api[_-]?key|private[_-]?key|authorization|encrypted|classified|sensitive|constructor|prototype)/i;
const operationKeys = ["get", "post", "patch", "put", "delete", "head", "options"];

function check(value) {
  if (!value) throw new Error(structureHint);
}
function fields(value, keys) {
  check(value && typeof value === "object" && !Array.isArray(value));
  const names = Object.keys(value);
  if (keys) check(names.every((name) => keys.includes(name)));
  return names;
}
function label(value, pattern = /^[a-z][a-z0-9_]{0,62}$/i) {
  check(typeof value === "string" && pattern.test(value) && !protectedName.test(value));
}
function description(value) {
  if (value !== undefined) label(value, /^[a-z0-9][a-z0-9 _.,-]{0,95}$/i);
}
function shape(rule, depth = 0) {
  check(depth <= 12);
  const names = fields(rule, [
    "type",
    "format",
    "properties",
    "required",
    "additionalProperties",
    "items",
    "minItems",
    "maxItems",
    "minimum",
    "maximum",
    "minLength",
    "maxLength",
    "enum",
  ]);
  check(["object", "array", "integer", "number", "string", "boolean"].includes(rule.type));
  for (const name of names) {
    const value = rule[name];
    switch (name) {
      case "type":
        break;
      case "format":
        check(rule.type === "string" && ["uuid", "date", "date-time", "uri"].includes(value));
        break;
      case "additionalProperties":
        check(value === false);
        break;
      case "properties":
        for (const key of fields(value)) {
          label(key);
          shape(value[key], depth + 1);
        }
        break;
      case "items":
        shape(value, depth + 1);
        break;
      case "enum":
      case "required":
        check(Array.isArray(value) && value.length <= 128);
        for (const item of value) label(item);
        break;
      default:
        check(typeof value === "number" && Math.abs(value) <= Number.MAX_SAFE_INTEGER);
    }
  }
}

export function readContract(raw, limit = contractLimit) {
  let doc;
  try {
    check(typeof raw === "string" && raw.length <= limit && encoder.encode(raw).length <= limit);
    doc = readComparisonJSON(raw);
  } catch {
    // JSON syntax errors may contain part of the user's document.
    throw new Error(structureHint);
  }
  const http = Object.hasOwn(doc || {}, "openapi");
  fields(
    doc,
    http
      ? ["openapi", "info", "components", "security", "paths"]
      : ["asyncapi", "info", "components", "channels"],
  );
  label(http ? doc.openapi : doc.asyncapi, http ? /^3\.[01]\.\d{1,3}$/ : /^2\.\d{1,3}\.\d{1,3}$/);
  if (doc.info !== undefined) {
    fields(doc.info, ["title", "version", "description"]);
    description(doc.info.title);
    description(doc.info.description);
    label(doc.info.version, /^[0-9a-z][0-9a-z.-]{0,31}$/i);
  }
  if (doc.components !== undefined)
    fields(doc.components, http ? ["schemas", "securitySchemes"] : ["schemas"]);
  const { schemas = {}, securitySchemes = {} } = doc.components || {};
  const sizes = new Map();
  let remaining = contractOutput - raw.length;
  for (const name of fields(schemas)) {
    label(name);
    shape(schemas[name]);
    sizes.set(name, JSON.stringify(schemas[name]).length);
  }
  for (const name of fields(securitySchemes)) {
    label(name);
    const scheme = securitySchemes[name];
    fields(scheme, ["type", "scheme"]);
    check(
      (scheme.type === "http" && scheme.scheme === "bearer") ||
        (scheme.type === "mutualTLS" && scheme.scheme === undefined),
    );
  }
  function security(value) {
    if (value === undefined) return;
    check(Array.isArray(value) && value.length <= 1);
    if (!value.length) return;
    const keys = fields(value[0]);
    const scope = value[0][keys[0]];
    check(
      keys.length === 1 &&
        Object.hasOwn(securitySchemes, keys[0]) &&
        Array.isArray(scope) &&
        scope.length === 0,
    );
  }
  // Permit one schema reference at a media, parameter or payload boundary.
  // Components themselves must be inline. Bound the expanded representation.
  function model(container, field = "schema") {
    const rule = container[field];
    if (rule?.$ref === undefined) return shape(rule);
    fields(rule, ["$ref"]);
    label(rule.$ref, /^#\/components\/schemas\/[a-z][a-z0-9_]{0,62}$/i);
    const name = rule.$ref.split("/").at(-1);
    check(sizes.has(name) && (remaining -= sizes.get(name)) >= 0);
    container[field] = schemas[name];
  }
  function parameters(value) {
    if (value === undefined) return;
    check(Array.isArray(value) && value.length <= 32);
    for (const parameter of value) {
      fields(parameter, ["name", "in", "required", "schema"]);
      label(parameter.name);
      check(["path", "query", "header"].includes(parameter.in));
      check(parameter.required === undefined || typeof parameter.required === "boolean");
      model(parameter);
    }
  }
  function body(value, request = false) {
    fields(value, request ? ["description", "content", "required"] : ["description", "content"]);
    description(value.description);
    check(value.required === undefined || typeof value.required === "boolean");
    if (value.content !== undefined) {
      fields(value.content, ["application/json"]);
      const media = value.content["application/json"];
      fields(media, ["schema"]);
      model(media);
    }
  }
  security(doc.security);
  const group = http ? doc.paths : doc.channels;
  const routes = fields(group);
  check(routes.length > 0 && routes.length <= 128);
  for (const route of routes) {
    const item = group[route];
    if (!http) {
      label(route, /^[a-z][a-z0-9_.-]{0,95}$/i);
      check(fields(item, ["publish", "subscribe"]).length);
      for (const operation of Object.values(item)) {
        fields(operation, ["operationId", "message"]);
        label(operation.operationId);
        fields(operation.message, ["payload"]);
        model(operation.message, "payload");
      }
      continue;
    }
    label(route, /^(?:\/(?:[a-z0-9][a-z0-9_-]{0,62}|\{[a-z][a-z0-9_]{0,62}\})){1,12}$/i);
    check(!/^\/(?:users|home|tmp|private|etc|opt|var|volumes)\//i.test(route) || /^\/users\/\{/i.test(route));
    fields(item, [...operationKeys, "parameters"]);
    parameters(item.parameters);
    check(operationKeys.some((method) => item[method]));
    for (const method of operationKeys) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      fields(op, [
        "operationId",
        "x-permission",
        "security",
        "parameters",
        "requestBody",
        "responses",
        "summary",
        "description",
      ]);
      label(op.operationId);
      if (op["x-permission"] !== undefined)
        label(op["x-permission"], /^[a-z][a-z0-9_.-]{0,62}:[a-z][a-z0-9_.-]{0,62}$/i);
      description(op.summary);
      description(op.description);
      security(op.security);
      parameters(op.parameters);
      if (op.requestBody !== undefined) body(op.requestBody, true);
      for (const code of fields(op.responses)) {
        label(code, /^(?:[1-5]\d\d|default)$/);
        body(op.responses[code]);
      }
    }
  }
  return doc;
}
