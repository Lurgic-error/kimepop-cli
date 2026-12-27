// The API file is a local request-shape hint. Authority, routing and credentials
// come from the selected Kimepop owners. Never dereference a network location.
import { checkEndpoints, destination, endpoint, fieldsFor, requiredField } from "./project-links.mjs";

export const openAPILimit = 8 << 20;
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const ensure = (ok, reason) => {
  if (!ok) throw new Error(reason);
};

function parse(bytes) {
  ensure(
    bytes instanceof Uint8Array && bytes.byteLength <= openAPILimit,
    "Choose an OpenAPI JSON file up to 8 MiB.",
  );
  let doc, raw;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    doc = JSON.parse(raw);
  } catch {
    throw Error("Choose a valid UTF-8 JSON file. YAML is not supported.");
  }
  // Match object keys only after JSON.parse has established valid strings and
  // punctuation. Reject duplicate names, including equivalent unicode escapes.
  const stack = [];
  let keysLeft = 131072;
  for (const [token] of raw.matchAll(/"(?:[^"\\]|\\.)*"(?:\s*:)?|[{}\[\]]/gu)) {
    if (token === "[" || token === "{") {
      ensure(stack.length < 48, "The document is nested too deeply.");
      stack.push(token === "{" ? new Set() : null);
    } else if (token === "}" || token === "]") stack.pop();
    else if (token.endsWith(":")) {
      ensure(--keysLeft >= 0, "Choose a smaller OpenAPI file with fewer keys.");
      const name = JSON.parse(token.slice(0, -1));
      const keys = stack.at(-1);
      ensure(!keys.has(name), "Remove duplicate JSON keys before importing.");
      keys.add(name);
    }
  }
  ensure(
    object(doc) && typeof doc.openapi === "string" && /^3\.[01]\.\d+$/.test(doc.openapi) && object(doc.paths),
    "Choose an OpenAPI 3.0 or 3.1 JSON document with paths.",
  );
  return doc;
}

function resolve(doc, kind, item) {
  const seen = new Set();
  const prefix = "#/components/" + kind + "/";
  while (object(item) && Object.hasOwn(item, "$ref")) {
    const ref = item.$ref;
    ensure(
      typeof ref === "string" &&
        ref.length <= 512 &&
        ref.startsWith(prefix) &&
        /^[a-zA-Z0-9_.-]+$/.test(ref.slice(prefix.length)),
      "Use a local reference to an OpenAPI component in this file.",
    );
    ensure(!seen.has(ref) && seen.size < 32, "Remove circular or excessively deep component references.");
    ensure(
      Object.keys(item).every((key) => ["$ref", "summary", "description"].includes(key)),
      "Use one unambiguous component reference without schema overrides.",
    );
    const name = ref.slice(prefix.length);
    const entries = doc.components?.[kind];
    ensure(
      object(entries) && Object.hasOwn(entries, name),
      "A local component reference could not be resolved.",
    );
    seen.add(ref);
    item = entries[name];
  }
  ensure(object(item), "Check the selected request's OpenAPI components.");
  return item;
}

const managedHeaders = new Set([
  "idempotency-key",
  "x-kimepop-integration",
  "x-kimepop-source",
  "x-kimepop-version",
  "x-kimepop-tenant",
]);

function operationSchemas(doc, item) {
  const post = item.post;
  const security = Object.hasOwn(post, "security") ? post.security : doc.security;
  const requirement = Array.isArray(security) && security.length === 1 && security[0];
  const names = object(requirement) ? Object.keys(requirement) : [];
  const name = names[0];
  const defs = doc.components?.securitySchemes;
  const scheme = object(defs) && Object.hasOwn(defs, name) && resolve(doc, "securitySchemes", defs[name]);
  ensure(
    names.length === 1 &&
      Array.isArray(requirement[name]) &&
      !requirement[name].length &&
      scheme?.type === "http" &&
      typeof scheme.scheme === "string" &&
      scheme.scheme.toLowerCase() === "bearer",
    "Choose a POST operation that requires bearer authentication.",
  );
  for (const owner of [item, post]) {
    if (!Object.hasOwn(owner, "parameters")) continue;
    ensure(
      Array.isArray(owner.parameters) && owner.parameters.length <= 128,
      "Check the operation parameters.",
    );
    for (const raw of owner.parameters) {
      const p = resolve(doc, "parameters", raw);
      if (p.required !== false && p.required !== undefined)
        ensure(
          p.required === true &&
            p.in === "header" &&
            typeof p.name === "string" &&
            managedHeaders.has(p.name.toLowerCase()),
          "This operation needs a parameter outside the supported service headers.",
        );
    }
  }
  ensure(
    object(post.responses) && [200, 201].some((code) => object(post.responses[code])),
    "Choose a POST operation with a 200 or 201 success response.",
  );
  const body = resolve(doc, "requestBodies", post.requestBody);
  const schema = body.content?.["application/json"]?.schema;
  ensure(schema, "Use a POST operation with a JSON request body.");
  const root = resolve(doc, "schemas", schema);
  if (Object.hasOwn(root, "anyOf") || Object.hasOwn(root, "oneOf")) {
    const variants = root.anyOf || root.oneOf;
    ensure(
      !(root.anyOf && root.oneOf) &&
        !root.properties &&
        !root.allOf &&
        !root.required &&
        !root.not &&
        Array.isArray(variants) &&
        variants.length > 0,
      "Choose a single explicit request schema or list of alternatives.",
    );
    return variants;
  }
  return [root];
}

function requestShape(doc, raw, fields, link, path, permission, propertyNames) {
  const schema = resolve(doc, "schemas", raw);
  ensure(
    !Object.hasOwn(schema, "x-target") || schema["x-target"] === link.target,
    "The documented target does not match the selected service.",
  );
  ensure(
    !Object.hasOwn(schema, "x-required-permission") || schema["x-required-permission"] === permission,
    "The documented permission differs from the target's create permission.",
  );
  const version = Object.hasOwn(schema, "x-version") ? schema["x-version"] : link.version;
  ensure(
    Number.isInteger(version) && version >= 1 && version <= 999999,
    "Use a positive contract version from 1 to 999999.",
  );
  ensure(
    schema.type === "object" &&
      object(schema.properties) &&
      !schema.allOf &&
      !schema.anyOf &&
      !schema.oneOf &&
      !schema.not &&
      !schema.if &&
      !schema.dependentRequired &&
      !schema["x-record-order"],
    "Use an object request with public scalar properties.",
  );
  if (!propertyNames.has(schema.properties))
    propertyNames.set(schema.properties, Object.keys(schema.properties));
  const names = propertyNames.get(schema.properties);
  ensure(names.length <= fields.size, "Use only public, writable scalar fields from the selected target.");
  const required = Object.hasOwn(schema, "required") ? schema.required : [];
  ensure(
    Array.isArray(required) &&
      required.length <= names.length &&
      required.every((k) => typeof k === "string" && Object.hasOwn(schema.properties, k)) &&
      new Set(required).size === required.length,
    "Check the request's required field names.",
  );
  const requiredNames = new Set(required);
  const selected = [];
  for (const name of names) {
    const property = resolve(doc, "schemas", schema.properties[name]);
    const f = fields.get(name);
    ensure(
      f &&
        !property.readOnly &&
        !property.writeOnly &&
        !property["x-sensitive"] &&
        !property["x-internal"] &&
        property.format !== "password",
      "Use only public, writable scalar fields from the selected target.",
    );
    const type = ["integer", "number", "boolean"].includes(f.type) ? f.type : "string";
    ensure(
      property.type === type &&
        !property.oneOf &&
        !property.anyOf &&
        !property.allOf &&
        !property.not &&
        !property.if,
      "The request type for " + f.name + " differs from the selected target.",
    );
    selected.push({ name: f.name, type: f.type, required: requiredNames.has(name) || requiredField(f) });
  }
  ensure(selected.length, "Choose a request that includes at least one public field.");
  for (const f of fields.values())
    if (requiredField(f))
      ensure(
        Object.hasOwn(schema.properties, f.name),
        "The request must include the required field " + f.name + ".",
      );
  return {
    path,
    version,
    source: link.source,
    sourceModule: link.sourceModule,
    target: link.target,
    targetModule: link.targetModule,
    permission,
    fields: selected,
  };
}

export function reviewOpenAPI(bytes, ctx, link) {
  const doc = parse(bytes);
  const target = endpoint(ctx, link, "target");
  const { path, permission } = destination(target,ctx);
  ensure(target && link.protocol === "rest", "Choose a target module and REST request first.");
  checkEndpoints(ctx, { ...link, path, permission });
  const fields = new Map(fieldsFor(ctx, link, "target").map((f) => [f.name, f]));
  ensure(
    !target.fields.some((f) => requiredField(f) && f.type !== "sequence" && !fields.has(f.name)),
    "The target requires a field that is not a public, writable scalar.",
  );
  const suffix = path.slice("/api/v1".length);
  const choices = [];
  const propertyNames = new WeakMap();
  let reason;
  // A small file can reference a large component many times. Bound expanded
  // work independently of input length, before building the review choices.
  let budget = 65536;
  let remainingPaths = 512;
  for (const [route, item] of Object.entries(doc.paths)) {
    if (!route.endsWith(suffix) || !object(item) || !object(item.post)) continue;
    ensure(--remainingPaths >= 0, "Select a smaller OpenAPI file with fewer matching paths.");
    const candidate = route === suffix ? path : route;
    let schemas;
    try {
      ensure(candidate.length <= 512, "Use a shorter collection path.");
      checkEndpoints(ctx, { ...link, path: candidate, permission });
      schemas = operationSchemas(doc, item);
    } catch (error) {
      reason ||= error;
      continue;
    }
    ensure(schemas.length <= 512, "Select a smaller OpenAPI file with fewer request alternatives.");
    for (const raw of schemas) {
      budget -= Math.max(1, fields.size);
      ensure(
        budget >= 0 && choices.length < 512,
        "Select a smaller OpenAPI file with fewer request alternatives.",
      );
      try {
        choices.push(requestShape(doc, raw, fields, link, candidate, permission, propertyNames));
      } catch (error) {
        reason ||= error;
      }
    }
  }
  if (!choices.length)
    throw reason || Error("No matching POST request for " + path + ". Check the target service and module.");
  return choices;
}

export function proposeRequest(ctx, link, request) {
  ensure(
    ["source", "sourceModule", "target", "targetModule"].every((k) => request[k] === link[k]) &&
      link.protocol === "rest" &&
      destination(endpoint(ctx, link, "target"),ctx).permission === request.permission,
    "The selected endpoints changed. Review the request again.",
  );
  const target = new Map(fieldsFor(ctx, link, "target").map((f) => [f.name, f]));
  const requested = new Set(request.fields.filter((f) => f.required).map((f) => f.name));
  for (const field of endpoint(ctx, link, "target").fields) {
    ensure(
      !requiredField(field) || field.type === "sequence" || requested.has(field.name),
      "The required target fields changed. Review the request again.",
    );
  }
  const source = new Map(fieldsFor(ctx, link, "source").map((f) => [f.name, f]));
  const prior = new Map(link.mappings.map((m) => [m.to, m]));
  const proposal = {
    ...link,
    path: request.path,
    version: request.version,
    permission: request.permission,
    enabled: false,
    mappings: [],
  };
  checkEndpoints(ctx, proposal);
  for (const field of request.fields) {
    const f = target.get(field.name);
    ensure(
      f && field.type === f.type && (!requiredField(f) || field.required),
      "The public target fields changed. Review the request again.",
    );
    const mapping = prior.get(field.name);
    const from = mapping?.from || field.name;
    if (source.get(from)?.type === field.type)
      proposal.mappings.push({
        from,
        to: field.name,
        type: field.type,
        required: field.required || !!mapping?.required,
        transform: mapping?.transform || "copy",
      });
  }
  return proposal;
}

export function checkRequestMappings(request, link) {
  const known = new Map(request.fields.map((f) => [f.name, f]));
  const required = new Set(request.fields.filter((f) => f.required).map((f) => f.name));
  for (const mapping of link.mappings) {
    ensure(known.get(mapping.to)?.type === mapping.type, "A mapping is outside the selected request.");
    if (mapping.required) required.delete(mapping.to);
  }
  if (required.size) throw Error("Map the required request field " + required.values().next().value + ".");
}
