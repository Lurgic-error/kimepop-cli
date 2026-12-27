// Local developer test plans belong to one project and tenant. Definitions
// hold variable names, never the values, request bodies or credentials. The
// generated service still authenticates and authorizes every test request.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { UserError } = require("../utils/project");
const { digest, readJSON, writeJSON } = require("./settings");
const writer = require("./operation-worker");
const active = new Set();
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const valid = (value, pattern) => typeof value === "string" && !/[\r\n]/.test(value) && pattern.test(value);
const forbidden =
  /^(?:constructor|prototype)$|^_|password|secret|credential|token|cookie|authorization|api_?key|private_?key|otp|passkey|recoverycodes|mfakey|deliverykey/i;
const identifier = (v) => valid(v, /^[a-zA-Z]\w{0,62}$/) && !forbidden.test(v);
const name = (v) =>
  valid(v, /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,59}$/u) &&
  v.trim() === v &&
  !/bearer |[A-Za-z0-9_-]{36,}|eyJ[-\w]*\./i.test(v);
const allowedHeaders = ["accept-language", "if-match", "if-none-match", "prefer"];
const problemType = "application/problem+json";
const fail = (msg) => {
  throw new UserError(msg);
};
function only(value, keys) {
  if (!object(value) || Object.keys(value).some((k) => !keys.includes(k)))
    fail("Use the supported request settings.");
}
function routeFor(ctx, id) {
  const route = ctx.info.routes.find((r) => r.id === id);
  if (!route) fail("The endpoint changed. Choose a current generated route.");
  return route;
}
function expected(raw, hidden) {
  only(raw, ["status", "kind", "path", "variable"]);
  const { status, kind, path, variable } = raw;
  if (!Number.isInteger(status) || !((status >= 200 && status < 300) || (status >= 400 && status < 500)))
    fail("Choose a 2xx response or a 4xx rejection.");
  if (status >= 400) {
    if (kind !== "denied" || path || variable)
      fail("A rejection must include an error response without application data.");
    return { status, kind };
  }
  if (
    !["list", "object", "exists", "absent", "equals", "size"].includes(kind) ||
    typeof path !== "string" ||
    path.length > 256 ||
    path.split(".").length > 12 ||
    path.split(".").some((k) => !(identifier(k) || /^\d{1,5}$/.test(k)) || hidden.has(k))
  )
    fail("Use a public response path such as data or data.0.name.");
  const compare = ["equals", "size"].includes(kind);
  if (compare ? !identifier(variable) : variable) fail("Use a variable for the expected value.");
  return { status, kind, path, ...(compare ? { variable } : {}) };
}
function bindings(route, group, values = {}, hidden) {
  if (group === "headers") values = normalizeHeaders(values);
  if (!object(values) || Object.keys(values).length > 64) fail("Use up to 64 named variables per section.");
  const required = [...route.path.matchAll(/\{(\w+)\}/g)].map((x) => x[1]);
  if (
    group === "params" &&
    (Object.keys(values).length !== required.length || required.some((k) => !Object.hasOwn(values, k)))
  )
    fail("Give each route identifier a variable.");
  if (group === "body" && route.method === "GET" && Object.keys(values).length)
    fail("A GET request has no body.");
  for (const [key, variable] of Object.entries(values)) {
    // A fixed format choice, never an arbitrary Accept header or a run variable.
    if (group === "headers" && key === "accept" && variable === problemType) continue;
    if (
      !(group === "headers" ? allowedHeaders.includes(key) : identifier(key) && !hidden.has(key)) ||
      !identifier(variable)
    )
      fail("Choose public field names, supported headers and short variable names.");
  }
  return { ...values };
}
function definition(ctx, raw) {
  only(raw, [
    "name",
    "collection",
    "route",
    "profile",
    "expect",
    "params",
    "query",
    "headers",
    "body",
    "file",
  ]);
  const route = routeFor(ctx, raw.route),
    hidden = ctx.hidden(route);
  const read = route.method === "GET";
  if (!name(raw.name) || !name(raw.collection))
    fail("Use short, non-sensitive request and collection names.");
  if (!["session", "anonymous", "temporary"].includes(raw.profile) || (!read && raw.profile !== "session"))
    fail("Choose the current session for writes.");
  if (!read && raw.expect !== undefined) fail("Writes need individual review in the request editor.");
  const value = { name: raw.name, collection: raw.collection, route: route.id, profile: raw.profile };
  for (const group of ["params", "query", "headers", "body"])
    value[group] = bindings(route, group, raw[group], hidden);
  if (Object.hasOwn(raw, "file")) {
    // A template describes only the operation and public destination field.
    // The account, record, verified file version and approval belong to a send.
    const owner = ctx.info.modules.find((m) => m.name === route.module && m.domain !== "iam");
    if (
      !owner?.idField ||
      !owner.base ||
      raw.profile !== "session" ||
      [value.query, value.headers, value.body].some((part) => Object.keys(part).length)
    )
      fail("File requests need a generated record and a fresh file selection.");
    const target = owner.base + "/{" + owner.idField + "}";
    if (owner.upload && route.method === "POST" && route.path === target + "/files") {
      only(raw.file, ["kind"]);
      if (raw.file.kind !== "multipart") fail("Choose the generated multipart file request.");
      value.file = { kind: "multipart" };
    } else {
      only(raw.file, ["kind", "field"]);
      const field = raw.file.field;
      if (
        owner.upload ||
        !owner.attachmentReader ||
        raw.file.kind !== "reference" ||
        route.method !== "PATCH" ||
        !ctx.info.routes.some((r) => r.module === owner.name && r.method === "GET" && r.path === target) ||
        route.path !== target ||
        !identifier(field) ||
        hidden.has(field) ||
        !owner.fields.some(
          (f) => f.name === field && !f.array && ["file", "image", "document"].includes(f.type),
        )
      )
        fail("Choose a managed file field on the generated record update.");
      value.file = { kind: "reference", field };
    }
  }
  if (read) value.expect = expected(raw.expect, hidden);
  return value;
}
function generate(ctx, module, collection, extra = "none", includeRecord = false) {
  if (!["none", "forbidden", "unauthenticated"].includes(extra) || (extra !== "none" && ctx.dev))
    fail("Choose an available secondary credential check.");
  const mod = ctx.info.modules.find((m) => m.name === module && m.domain !== "iam" && m.base && m.idField);
  const find = (path) =>
    mod && ctx.info.routes.find((r) => r.module === mod.name && r.method === "GET" && r.path === path);
  const list = find(mod?.base);
  if (!list || !list.permission || list.path.includes("{") || list.contract)
    fail("Choose a generated business collection with list access.");
  const base = { collection, route: list.id, profile: "session" };
  const plans = [{ ...base, name: "Read records", expect: { kind: "list", status: 200, path: "data" } }];
  if (!ctx.dev)
    plans.push({
      ...base,
      name: "Reject anonymous",
      profile: "anonymous",
      expect: { kind: "denied", status: 401 },
    });
  const detail = find(mod.base + "/{" + mod.idField + "}");
  if (detail)
    plans.push({
      ...base,
      name: "Unknown record",
      route: detail.id,
      params: { [mod.idField]: "missingId" },
      expect: { kind: "denied", status: 404 },
    });
  if (typeof includeRecord !== "boolean" || (includeRecord && !detail))
    fail("Choose a module with a generated record read.");
  if (includeRecord) {
    const params = { [mod.idField]: "recordId" };
    plans.push({
      ...base,
      name: "Record identity",
      route: detail.id,
      params,
      expect: { kind: "equals", path: "data." + mod.idField, variable: "recordId", status: 200 },
    });
    const files = find(detail.path + "/files");
    if (files) {
      plans.push({
        ...base,
        name: "List attachments",
        route: files.id,
        params,
        expect: { kind: "list", path: "data", status: 200 },
      });
      if (!ctx.dev)
        plans.push({
          ...base,
          name: "Protect attachments",
          route: files.id,
          params,
          profile: "anonymous",
          expect: { kind: "denied", status: 401 },
        });
    }
  }
  if (extra !== "none") {
    const invalid = extra === "unauthenticated";
    plans.push({
      ...base,
      name: invalid ? "Reject invalid credential" : "Deny restricted credential",
      profile: "temporary",
      expect: { kind: "denied", status: invalid ? 401 : 403 },
    });
  }
  return plans.map((raw) => definition(ctx, raw));
}

// Evaluate the actual response before localApi removes private error details.
// An invented fallback error code can never make a negative test pass.
function assess(ctx, route, expect, compare, status, value, problem) {
  if (status !== expect.status) return "status";
  if (!object(value)) return "envelope";
  if (ctx.privateResponse(value, route)) return "protected";
  if (expect.kind === "denied") {
    if (problem) return problem === "verified" ? "passed" : "problem";
    const reason = value.error?.code || value.error?.message || value.message;
    return (value.success === false || object(value.error)) &&
      typeof reason === "string" &&
      reason.length > 0 &&
      value.data == null
      ? "passed"
      : "denial";
  }
  if (value.success === false || value.error) return "envelope";
  let field = value,
    exists = true;
  for (const key of expect.path.split(".")) {
    if (!field || typeof field !== "object" || !Object.hasOwn(field, key)) {
      exists = false;
      break;
    }
    field = field[key];
  }
  const ok =
    expect.kind === "absent"
      ? !exists
      : exists &&
        (expect.kind === "exists" ||
          (expect.kind === "list" && Array.isArray(field) && field.every(object)) ||
          (expect.kind === "object" && object(field)) ||
          (expect.kind === "equals" && field === compare) ||
          (expect.kind === "size" && Array.isArray(field) && field.length === compare));
  return ok ? "passed" : "assertion";
}

function normalizeHeaders(raw) {
  if (!object(raw)) fail("Use a JSON object for request headers.");
  const result = {};
  for (const [name, value] of Object.entries(raw)) {
    const key = name.toLowerCase();
    if (!(allowedHeaders.includes(key) || (key === "accept" && value === problemType)) || Object.hasOwn(result, key))
      fail("Use each supported header once. Set credentials in Authentication.");
    result[key] = value;
  }
  return result;
}
// Never send detail, field paths or arbitrary provider values to the console.
// Check the original representation, including its media type, before redaction.
function problemFormat(accept, type, status, value) {
  if (accept !== problemType || status < 400) return;
  const matches = type?.split(";")[0].trim().toLowerCase() === problemType &&
    object(value) && Object.keys(value).length === 6 && value.type === "about:blank" && value.status === status &&
    valid(value.code, /^[A-Z][A-Z0-9_]{0,63}$/) &&
    [value.title, value.detail].every(text => typeof text === "string" && text.trim().length > 0) &&
    Array.isArray(value.fields) && value.fields.every(path => valid(path, /^\/(?:[^~]|~[01])*$/));
  return matches ? "verified" : "unsupported";
}
function requestHeaders(raw = {}) {
  const result = normalizeHeaders(raw);
  for (const value of Object.values(result)) {
    if (!valid(value, /^[\x20-\x7e]{1,256}$/) || !value.trim() || /bearer /i.test(value))
      fail("Use one short value per allowed request header.");
  }
  return result;
}
function account(ctx, profile, bearer) {
  if (profile === "temporary") {
    if (ctx.dev || !valid(bearer, /^[a-zA-Z0-9_.~-]{16,8192}$/))
      fail("Supply a temporary test bearer for this run.");
    return bearer;
  }
  if (bearer !== undefined) fail("Supply a bearer only for temporary access.");
  if (profile === "anonymous" && !ctx.dev) return undefined;
  if (profile === "session") return ctx.token;
  fail("Choose an available authentication profile.");
}
function prepare(ctx, input) {
  const route = routeFor(ctx, input.route);
  if (route.method !== "GET") fail("Automated requests use GET only. Review writes individually.");
  if (!ctx.host) fail("Start this service from Server first.");
  const hidden = ctx.hidden(route);
  if (Object.keys(input.query || {}).some((key) => hidden.has(key))) fail("Use public query parameters.");
  const request = {
    method: "GET",
    path: ctx.buildPath(route, input.params, input.query),
    requestHeaders: requestHeaders(input.headers),
  };
  const token = account(ctx, input.profile, input.bearer);
  if (input.expect)
    request.assess = (status, value, problem) =>
      assess(ctx, route, input.expect, input.compare, status, value, problem);
  return async (deadline) => {
    ctx.check();
    const response = await ctx.read(request, token, deadline);
    ctx.check();
    return ctx.redact(response, hidden);
  };
}

function preparePlan(ctx, plan, d) {
  const { id, generated, ...raw } = plan;
  const validated = definition(ctx, raw);
  const variables = d.variables ?? {};
  if (!object(variables) || Object.keys(variables).length > 128) fail("Use a JSON object of run variables.");
  const variable = (name) => {
    if (!Object.hasOwn(variables, name) || variables[name] === undefined)
      fail("Provide a value for variable " + name + ".");
    const value = variables[name];
    if (object(value) || Array.isArray(value)) fail("Use scalar values for read-only run variables.");
    return value;
  };
  const resolved = { route: validated.route, profile: validated.profile, expect: validated.expect };
  if (plan.profile === "temporary") {
    if (generated && ctx.token && d.bearer === ctx.token)
      fail("Use a different temporary test bearer for the negative check.");
    resolved.bearer = d.bearer;
  }
  for (const group of ["params", "query", "headers"])
    resolved[group] = Object.fromEntries(
      Object.entries(validated[group]).map(([key, name]) => [
        key,
        group === "headers" && key === "accept" ? problemType :
          plan.generated && group === "params" && name === "missingId" ? randomUUID() : String(variable(name)),
      ]),
    );
  if (resolved.expect.variable) {
    resolved.compare = variable(resolved.expect.variable);
    if (resolved.expect.kind === "size" && (!Number.isSafeInteger(resolved.compare) || resolved.compare < 0))
      fail("Give the expected array size as a non-negative integer.");
  }
  if (plan.profile === "session" && !ctx.dev && !ctx.token)
    fail("Connect an account to run current-session checks.");
  return prepare(ctx, resolved);
}
function load(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.nlink !== 1 || info.size > 8 << 20))
    fail("Check the private API test library.");
  const data = readJSON(file, { format: 1, requests: [], history: [], receipts: [] });
  if (
    data?.format !== 1 ||
    !Array.isArray(data.requests) ||
    !Array.isArray(data.history) ||
    !Array.isArray(data.receipts) ||
    data.requests.length > 250 ||
    data.history.length > 50 ||
    new Set(data.requests.map((r) => r.id)).size !== data.requests.length
  )
    fail("The private API test library needs repair.");
  return data;
}
async function execute(ctx, d, requests) {
  const collection = requests.filter((r) => r.collection === d.collection);
  const selected = collection.filter((r) => r.route.startsWith("GET "));
  if (!selected.length) fail("Select a collection with GET requests. Review writes individually.");
  const reads = selected.map((plan) => preparePlan(ctx, plan, d));
  const started = Date.now(),
    results = [];
  for (let i = 0; i < selected.length; i++) {
    const { id, name, route, profile, expect } = selected[i];
    const row = {
      id,
      name,
      route,
      module: routeFor(ctx, route).module,
      requestFingerprint: digest(selected[i]),
      profile,
      ...(selected[i].headers.accept === problemType && { problemDetails: true }),
      expect,
      status: null,
      duration: null,
      reason: "unavailable",
      passed: false,
    };
    const remaining = 40000 - (Date.now() - started);
    if (remaining <= 0) row.reason = "timeout";
    else {
      try {
        const response = await reads[i](Math.min(remaining, 7000));
        row.status = response.status;
        row.duration = response.duration;
        row.reason = response.assessment;
        row.passed = row.reason === "passed";
      } catch {
        ctx.check();
      }
    }
    results.push(row);
  }
  return {
    id: d.id,
    revision: ctx.revision,
    collection: d.collection,
    at: new Date(started).toISOString(),
    duration: Date.now() - started,
    manual: collection.length - selected.length,
    results,
  };
}
// Keep evidence scoped to an existing test in the active project and tenant.
// Old histories without an exact module and source revision are never upgraded
// by inference. A newer failed or stale run must not expose an older pass.
function evidence(ctx, data) {
  const routes = new Map(ctx.info.routes.map((r) => [r.id, r]));
  const latest = new Map();
  const seen = new Set();
  for (const run of data.history) {
    if (!valid(run.id, uuid) || seen.has(run.id) || !Array.isArray(run.results))
      fail("Check the API test history.");
    seen.add(run.id);
    const requests = new Set();
    for (const row of run.results) {
      if (!valid(row?.id, uuid) || requests.has(row.id)) fail("Check the API test history.");
      requests.add(row.id);
      if (!latest.has(row.id)) latest.set(row.id, { run, row });
    }
  }
  const tests = [];
  for (const request of data.requests) {
    const route = routes.get(request.route);
    if (!route || route.method !== "GET" || !route.module) continue;
    if (!valid(request.id, uuid) || !name(request.collection) || !name(request.name))
      fail("Check the saved API test identities.");
    const record = latest.get(request.id);
    let result = null;
    if (record) {
      const { run, row } = record;
      if (
        run.revision === ctx.revision &&
        row.requestFingerprint === digest(request) &&
        row.module === route.module &&
        row.route === route.id &&
        row.name === request.name &&
        object(request.expect) && isDeepStrictEqual(row.expect, request.expect) &&
        row.profile === request.profile &&
        run.collection === request.collection &&
        typeof run.at === "string" && Number.isFinite(Date.parse(run.at))
      ) {
        const status = Number.isInteger(row.status) && row.status >= 100 && row.status <= 599 ? row.status : null;
        result = {
          runId: run.id,
          source: ctx.revision,
          at: new Date(run.at).toISOString(),
          status,
          passed: row.passed === true && row.reason === "passed" && status === request.expect.status,
        };
      }
    }
    tests.push({
      id: request.id, name: request.name, collection: request.collection,
      module: route.module, route: route.id, result, stale: !!record && !result,
    });
  }
  return { revision: ctx.revision, tests };
}
async function studio(ctx, d) {
  if (d.operation === "probe") {
    const read = prepare(ctx, {
      route: d.route,
      params: d.params,
      query: d.query,
      headers: d.headers,
      profile: d.profile,
      bearer: d.bearer,
    });
    return read().catch(() => fail("Read failed. Check the managed service and its current session."));
  }
  const file = path.join(ctx.stateDir, "api-studio-" + ctx.scope + ".json");
  if (d.operation === "requirement-review")
    return require("./requirement-review").review(ctx, d, file, () => evidence(ctx, load(file)));
  const data = load(file);
  if (d.operation === "evidence") {
    // The loopback host replaces consoleOrigin on every /admin request.
    // Scope and result selection come exclusively from this service session.
    only(d,["action","operation","revision","archiveScope","consoleOrigin"]);
    ctx.check();
    return evidence(ctx,data);
  }
  const library = () => ({ requests: data.requests, history: data.history, version: digest(data) });
  if (d.operation === "library") return library();
  if (!valid(d.id, uuid)) fail("Choose a valid API test operation ID.");
  const key = digest([file, d.id]);
  const receipt = data.receipts.find((r) => r.id === d.id);
  if (d.operation === "receipt")
    return receipt || { id: d.id, state: active.has(key) ? "pending" : "unconfirmed" };
  if (receipt || active.has(key)) fail("Operation already submitted. Check status.");
  if (d.confirmed !== true || !["save", "remove", "generate", "run"].includes(d.operation))
    fail("Confirm the API test operation.");
  if (d.version !== digest(data)) fail("The collection changed. Refresh before trying again.");
  active.add(key);
  try {
    if (d.operation === "remove") {
      const index = data.requests.findIndex((r) => r.id === d.requestId);
      if (index < 0) fail("This saved request is unavailable.");
      data.requests.splice(index, 1);
    } else if (d.operation === "run") {
      const history = await execute(ctx, d, data.requests);
      data.history = [history, ...data.history.slice(0, 49)];
    } else {
      const generated = d.operation === "generate";
      const items = generated
        ? generate(ctx, d.module, d.collection, d.extra, d.includeRecord)
        : [definition(ctx, d.request)];
      for (const item of items) {
        const peers = data.requests.filter((r) => r.collection === item.collection);
        if (peers.some((r) => r.name === item.name)) fail("Choose a different name within this collection.");
        if (peers.length >= 25 || data.requests.length >= 250)
          fail("Keep up to 25 requests per collection and 250 per project.");
        data.requests.push({ ...item, id: randomUUID(), generated });
      }
    }
    data.receipts = [{ id: d.id, operation: d.operation, state: "complete" }, ...data.receipts.slice(0, 499)];
    ctx.check();
    if (Buffer.byteLength(JSON.stringify(data)) > 8 << 20)
      fail("This test library is full. Remove unused requests.");
    const lock = file + ".lock";
    const token = randomUUID();
    try {
      writer.takeLock(lock, token);
    } catch {
      fail("Another console may be saving API tests. Check status and refresh.");
    }
    try {
      if (d.version !== digest(load(file))) fail("The collection changed. Refresh before trying again.");
      writeJSON(file, data);
    } finally {
      if (writer.ownerOf(lock)?.token === token) fs.unlinkSync(lock);
    }
    return library();
  } finally {
    active.delete(key);
  }
}
module.exports = { studio, requestHeaders, problemFormat };
