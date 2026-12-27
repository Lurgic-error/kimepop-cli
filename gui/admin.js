// All reads and record writes use routes and authorization from the running
// application. A browser never supplies a host, a file path or an executable.
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const { promisify } = require("node:util");
const execute = promisify(require("node:child_process").execFile);
const { createHash, randomUUID, timingSafeEqual } = require("node:crypto");
const { UserError } = require("../utils/project");
const temporary = require("./temporary-access");
const fail = (msg) => {
  throw new UserError(msg);
};
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const secret =
  /password|credential|token|secret|authorization|privatekey|api[_-]?key|otp|passkey|recoverycodes|mfakey|deliverykey|sessioncookie|^_/i;
const allowedId = /^[a-z0-9][a-z0-9_.@:-]{0,199}$/i;
const digest = (value) => createHash("sha256").update(value).digest("hex");
function redact(value, protectedNames) {
  if (Array.isArray(value)) return value.map((v) => redact(v, protectedNames));
  if (!object(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !secret.test(key) && !protectedNames?.has(key))
      .map(([k, v]) => [k, redact(v, protectedNames)]),
  );
}
function redactResponse(response, hidden) {
  // A valid field name can also be HTTP metadata (for example, duration).
  return { ...response, body: redact(response.body, hidden) };
}
const protectedType = (field) => field.classified || ["secret", "encrypted"].includes(field.type);
function protectedFields(fields, names = new Set()) {
  for (const f of fields || []) {
    if (protectedType(f)) names.add(f.name);
    if (Array.isArray(f.properties)) protectedFields(f.properties, names);
  }
  return names;
}
function containsProtected(value, names, strict = false) {
  if (Array.isArray(value)) return value.some((v) => containsProtected(v, names, strict));
  return (
    object(value) && Object.keys(value).some((key) =>
      names.has(key) || (strict && key !== "_id" && secret.test(key)) || containsProtected(value[key], names, strict))
  );
}
function safeFile(root, relative) {
  const file = path.join(root, relative);
  if (!fs.existsSync(file)) return "";
  if (fs.realpathSync(file) !== file || !fs.statSync(file).isFile() || fs.statSync(file).size > 16 << 20)
    fail("Unsafe project document.");
  return fs.readFileSync(file, "utf8");
}
// Join only saved, public designer metadata to routes already emitted by
// the generator. Never synthesize a path, a grant, a handler or its defaults.
function actionContracts(module, methods, prefix) {
  if (module.domain === "iam") return;
  const fields = new Map(module.fields.filter((f) => !secret.test(f.name) && !protectedType(f) &&
    !f.conditionalVisibility && !f.options?.visibleWhen).map((f) => [f.name, f]));
  const actions = module.behavior?.customActions || {};
  // A module can expose a single action with no standard GET or POST.
  // Derive its mount from the generated route, including any parent IDs.
  function match(action, record = false) {
    return methods.find((r) => {
      if (r.method !== action.method || r.permission !== action.permission) return false;
      const parts = r.path.slice(prefix.length + 1).split("/");
      if (parts.pop() !== action.path) return false;
      if (record && !/^\{\w+\}$/.test(parts.pop())) return false;
      const mount = parts.at(-1);
      return (
        !!mount && !mount.includes("{") && (!module.behavior?.basePath || module.behavior.basePath === mount)
      );
    });
  }
  for (const [name, action] of Object.entries(actions)) {
    const record = !action.target || action.target === "record";
    const route = match(action, record);
    if (!route) continue;
    const contract = { name };
    if (action.builtin === "records") {
      const base = route.path.slice(0, route.path.lastIndexOf("/"));
      const list = methods.find((r) => r.path === base && r.method === "GET");
      if (!list?.permission) continue;
      const { projectionInput } = require("./web/domain.mjs");
      let input;
      try {
        input = projectionInput(action.projection, fields, ["list"], module);
      } catch {
        // A richer or protected source contract must remain outside the
        // guided tester. Preserve the existing generated route as-is.
        continue;
      }
      const { filters, columns, limit } = action.projection;
      contract.read = list.permission;
      contract.limit = limit;
      contract.query = Object.entries(filters).map(([name, key]) => ({
        name,
        ...input[name],
        type: fields.get(key).type,
      }));
      contract.response = Object.entries(columns).map(([name, key]) => ({
        name,
        type: fields.get(key).type,
      }));
    } else if (action.builtin === "transitions") {
      contract.query = [{ name: "stage", type: "enum", values: module.statuses, required: true }];
      contract.response = [
        { name: "stage", type: "string" },
        { name: "destinations", type: "string[]" },
        { name: "terminal", type: "boolean" },
      ];
    } else if (action.builtin === "workflow") {
      contract.response = [
        { name: "statuses", type: "string[]" },
        { name: "initialStatus", type: "string" },
      ];
    } else if (action.builtin === "publish") {
      contract.body = [{ name: "reason", type: "string", required: true }];
      contract.response = [{ name: "accepted", type: "boolean" }];
    } else if (record) {
      contract.body = Object.entries(action.input || {})
        .filter(([key]) => !secret.test(key))
        .map(([name, { type, required, values }]) => ({ name, type, required, values }));
    }
    route.contract = contract;
  }
  for (const [name, action] of Object.entries(module.handlerResponses || {})) {
    const route = match(action);
    if (!route) continue;
    const response = Object.entries(action.output || {})
      .filter(([key]) => !secret.test(key))
      .map(([name, { type, required }]) => ({ name, type, required }));
    if (response.length) route.contract = { name, response };
  }
}
const batchOperations = new Set([
  "POST bulk",
  "PATCH bulk",
  "DELETE bulk",
  "PATCH bulk/archive",
  "PATCH bulk/restore",
]);
function catalogue(root, design, prefix) {
  if (!/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(prefix)) fail("Check API_PREFIX.");
  const go = design.runtime === "go";
  const iam = ["users", "roles", "sessions"].every((name) =>
    design.modules.some((m) => m.name === name && m.domain === "iam"),
  );
  const routes = [],
    modules = [];
  const auditSource = go ? "" : safeFile(root, "src/core/builders/buildMakeRoutes.js");
  const auditEnabled = auditSource.includes("KIMEPOP_CONSOLE_AUDIT");
  const docs = go ? safeFile(root, "docs/API.md") : "";
  // Resolve every generated mount before matching children. The order of
  // modules in a saved design is not a parent/child guarantee.
  const documents = new Map();
  for (const m of design.modules) {
    const depth = m.name.split("/").length;
    const document = go
      ? docs.split("\n## " + m.name + "\n")[1]?.split("\n## ")[0] || ""
      : safeFile(root, "src/modules/" + m.name + "/docs/API.md");
    const methods = [];
    for (const row of document.split("\n")) {
      const match = row.match(
        /^\| (GET|POST|DELETE|PATCH|PUT) \| `(\/api\/v1\/[a-z0-9_{}\/-]+)` \| `?([^|`]*?)`? \| ([^|]*)/i,
      );
      if (!match) continue;
      const [, method, raw, permission, description] = match;
      const routePath = prefix + raw.slice("/api/v1".length);
      const id = method + " " + routePath;
      const suffix = raw.slice("/api/v1/".length).split("/").slice(depth).join("/");
      const route = {
        id,
        module: m.name,
        method,
        path: routePath,
        permission: permission.trim(),
        description: description.trim(),
        ...(batchOperations.has(method + " " + suffix) ? { bulk: true } : {}),
      };
      methods.push(route);
    }
    const mounts = new Set(
      methods.map((r) =>
        r.path
          .slice(prefix.length + 1)
          .split("/")
          .slice(0, depth)
          .join("/"),
      ),
    );
    const [mount] = mounts;
    const parts = mount?.split("/");
    const exact =
      mounts.size === 1 &&
      parts.length === depth &&
      parts.every((s) => /^[\w-]+$/.test(s)) &&
      (!m.behavior?.basePath || m.behavior.basePath === parts.at(-1));
    documents.set(m.name, { document, methods, mount: exact ? mount : undefined });
  }
  for (const m of design.modules) {
    const { document, methods, mount } = documents.get(m.name);
    routes.push(...methods);
    // Only a documented collection operation can drive Records. Never
    // substitute an item, lookup, custom query or batch operation.
    const owner = path.posix.dirname(m.name);
    const matches =
      mount &&
      (owner === "." ||
        (documents.get(owner)?.mount === path.posix.dirname(mount) &&
          !["lookup", "bulk", "archive", "restore", "status"].includes(path.posix.basename(mount))));
    const collection =
      matches && methods.find((r) => ["GET", "POST"].includes(r.method) && r.path === prefix + "/" + mount);
    let base = collection?.path;
    // A List/Create-only API has no item path, but both generators declare the
    // identifier independently of the routes. Never synthesize an item URL.
    const declared = go
      ? document.match(/^ID field `([A-Za-z]\w*Id)`\./m)
      : document.match(
          /^Every record additionally carries the framework's base fields[^\n]*\n`([A-Za-z]\w*Id)`, `isArchived`,/m,
        );
    const ids = new Set(
      methods
        .filter((r) => r.path.startsWith(base + "/{"))
        .map(
          (r) =>
            r.path
              .slice(base.length + 1)
              .split("/")[0]
              .match(/^\{(\w+)\}$/)?.[1],
        ),
    );
    if (declared) ids.add(declared[1]);
    if (ids.size > 1 || ids.has(undefined)) base = undefined;
    const idField = base && [...ids][0];
    const parent = m.recordParent;
    const recordParent =
      owner !== "." &&
      base &&
      m.domain !== "iam" &&
      parent?.module === owner &&
      typeof parent.field === "string" &&
      /^[a-z][a-z0-9_]*$/i.test(parent.field) &&
      !(parent.field in Object.prototype) &&
      !secret.test(parent.field) &&
      !m.fields.some((f) => f.name === parent.field);
    if (
      auditEnabled &&
      m.domain !== "iam" &&
      idField &&
      !["userId", "sessionId", "roleId"].includes(idField)
    ) {
      const find = methods.find((r) => r.method === "GET" && r.path === base + "/{" + idField + "}");
      if (
        find &&
        auditSource.includes('authorize("console:listFiles")') &&
        m.fields.some((f) => ["file", "image", "document"].includes(f.type)) &&
        !methods.some((r) => r.path.startsWith(find.path + "/files"))
      ) {
        for (const [suffix, permission, description] of [
          ["/files", "console:listFiles", "List the record's active, granted file references."],
          [
            "/files/{attachmentKey}",
            "console:downloadFile",
            "Download a granted reference. Requires console:listFiles.",
          ],
        ])
          routes.push({
            id: find.id + suffix,
            module: m.name,
            method: "GET",
            path: find.path + suffix,
            permission,
            synthetic: true,
            description: description + " Requires " + find.permission + " and an active managed grant.",
          });
      }
      if (find && !methods.some((r) => r.path === find.path + "/audit")) {
        routes.push({
          id: find.id + "/audit",
          module: m.name,
          method: "GET",
          path: find.path + "/audit",
          permission: "console:audit",
          synthetic: true,
          description:
            "Read event metadata. Also requires " + find.permission + " and visible record access.",
        });
        if (
          auditSource.includes('authorize("console:auditExport")') &&
          !methods.some((r) => r.path === find.path + "/audit/export")
        ) {
          routes.push({
            id: find.id + "/audit/export",
            module: m.name,
            method: "GET",
            path: find.path + "/audit/export",
            permission: "console:auditExport",
            synthetic: true,
            description:
              "Export metadata. Requires record access, console:audit and " + find.permission + ".",
          });
        }
      }
    }
    actionContracts(m, methods, prefix);
    const upload = !!(
      (go || (m.behavior?.files && auditSource.includes("module.exports.supportsDocumentRoutes = true;"))) &&
      idField &&
      methods.some((r) => r.method === "POST" && r.path === base + "/{" + idField + "}/files")
    );
    // Project the same pair of grants the service enforces. Trust only
    // matched, installed routes and their own module's declared read grant.
    if (base && m.domain !== "iam" && (upload || m.behavior?.exportFields?.length)) {
      const { documentOperations } = require("./web/domain.mjs");
      const capabilities = { files: upload, exportFields: m.behavior?.exportFields };
      for (const { name, method, path } of documentOperations({ behavior: capabilities })) {
        const item = "/{" + idField + "}";
        const target = base + path.replace("/{id}", item);
        const parent = base + (name === "export" ? "" : item);
        const read = methods.find((r) => r.method === "GET" && r.path === parent)?.permission;
        const route = methods.find((r) => r.method === method && r.path === target);
        if (!read || !route?.permission || route.contract) continue;
        route.contract = { name, read };
        if (name === "deleteFile")
          route.contract.body = [{ name: "reason", type: "string", required: true }];
      }
    }
    modules.push({
      upload,
      attachmentReader: routes.some(
        (r) =>
          r.module === m.name &&
          r.method === "GET" &&
          r.path === base + "/{" + idField + "}/files/{attachmentKey}",
      ),
      name: m.name,
      ...(recordParent ? { recordParent: { module: owner, field: parent.field } } : {}),
      domain: m.domain,
      base,
      idField,
      statuses: m.statuses,
      ...(m.domain !== "iam" && m.behavior?.softDelete &&
        (go ? safeFile(root, "internal/modules/" + m.name + "/module_gen.go").includes("core.Module.SupportsTrash")
          : safeFile(root, "src/modules/" + m.name + "/_generated/schema.js").includes("schema.$kimepopTrash = true;"))
        ? {softDelete:true} : {}),
      writeOnly:
        m.domain === "iam"
          ? []
          : m.fields
              .filter(
                (f) =>
                  protectedType(f) &&
                  !f.array &&
                  !f.internal &&
                  !f.computed &&
                  !m.behavior?.computed?.[f.name],
              )
              .map((f) => ({
                name: f.name,
                type: f.type,
                ...(f.classified ? { classified: true } : {}),
                required: !!f.required,
                ...(f.updatable === false ? { updatable: false } : {}),
              })),
      fields: m.fields
        .filter((f) => !m.behavior?.computed?.[f.name] && !secret.test(f.name) && !protectedType(f))
        .map(({ name, type, required, array, arg, options, conditionalVisibility }) => ({
          name,
          type,
          required,
          array,
          arg,
          options,
          ...(conditionalVisibility ? { conditionalVisibility: true } : {}),
        })),
    });
  }
  if (new Set(routes.map((r) => r.id)).size !== routes.length)
    fail("Ambiguous generated route. Regenerate the project.");
  const grants = new Set(routes.map((r) => r.permission).filter(Boolean));
  if (iam && !go && design.modules.some(m => m.fieldGrants?.length || m.reviewGrants?.length || m.escalationGrants?.length)) {
    // Saving a spec is not sufficient to make a new grant assignable.
    // Match named fields against the installed generated registry without
    // loading project JavaScript or exposing values from the declarations.
    const source = safeFile(root, "src/modules/roles/_generated/permissions.registry.js");
    const line = /^const ALL_PERMISSIONS = Object\.freeze\((\[.*\])\);$/m.exec(source)?.[1];
    let registered;
    try { if (line) registered = JSON.parse(line); } catch { /* No verified grant list. */ }
    if (Array.isArray(registered)) {
      const active = new Set(registered);
      for (const m of design.modules)
        for (const permission of [...(m.fieldGrants || []), ...(m.reviewGrants || []), ...(m.escalationGrants || [])])
          if (active.has(permission)) grants.add(permission);
    }
  }
  if (iam && go) {
    const file = safeFile(root, "internal/modules/roles/permissions.json");
    if (file) for (const permission of JSON.parse(file)) grants.add(permission);
  }
  if (iam && !go && safeFile(root, "src/modules/auth/account-policy/assignments.js"))
    for (const permission of Object.values(temporary.grantOperations)) grants.add(permission);
  const directory = { iam, modules, routes, grants: [...grants].sort() };
  // These facts are checked locally when selecting an issuer. Only the
  // issuer's verified catalogue is published to its own role editor.
  if (!iam) {
    const business = design.modules.filter(m => m.domain !== "iam");
    Object.defineProperties(directory, {
      fieldGrants: { value: [...new Set(business.flatMap(m => m.fieldGrants || []))] },
      staleFieldPolicy: { value: business.some(m => m.staleFieldPolicy) },
      reviewGrants: { value: [...new Set(business.flatMap(m => m.reviewGrants || []))] },
      staleReviewPolicy: { value: business.some(m => m.staleReviewPolicy) },
    });
  }
  return directory;
}
function buildPath(route, params = {}, query = {}) {
  if (!object(params) || !object(query)) fail("Use named path and query parameters.");
  const required = new Set();
  const url = route.path.replace(/\{(\w+)\}/g, (_, key) => {
    const id = params[key];
    required.add(key);
    if (!Object.hasOwn(params, key) || typeof id !== "string" || !allowedId.test(id))
      fail("Check the record identifier for " + key + ".");
    return encodeURIComponent(id);
  });
  if (Object.keys(params).length !== required.size || /[{}]/.test(url))
    fail("The route parameters do not match.");
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (
      !/^[a-zA-Z]\w{0,62}$/.test(key) ||
      secret.test(key) ||
      typeof value !== "string" ||
      value.length > 2048
    )
      fail("Use short, non-sensitive query values.");
    search.set(key, value);
  }
  return url + (search.size ? "?" + search : "");
}
async function localApi(origin, env, route, body, token, id, deadline) {
  const url = new URL(origin);
  if (!/^https?:$/.test(url.protocol) || url.hostname !== "127.0.0.1" || !url.port || url.origin !== origin)
    fail("Start a local API from Server.");
  const tls = url.protocol === "https:";
  const opts = {
    method: route.method,
    ...(deadline ? { signal: AbortSignal.timeout(deadline) } : {}),
    path: route.path,
    agent: false,
    headers: {
      accept: "application/json",
      ...(route.requestHeaders ? require("./api-studio").requestHeaders(route.requestHeaders) : {}),
      ...(token ? { authorization: "Bearer " + token } : {}),
      ...(route.emptyFile ? { "x-kimepop-empty-file": route.emptyFile } : {}),
      ...(id ? { "x-correlation-id": id } : {}),
    },
  };
  if (tls) {
    try {
      for (const k of ["ca", "cert", "key"])
        opts[k] = fs.readFileSync(env["KIMEPOP_CONSOLE_" + k.toUpperCase()]);
      opts.rejectUnauthorized = true;
    } catch {
      fail("Supply the console CA, certificate and key in the local environment for mutual TLS.");
    }
  }
  const multipart = body instanceof FormData ? new Response(body) : null;
  const json = multipart
    ? Buffer.from(await multipart.arrayBuffer())
    : body === undefined
      ? null
      : JSON.stringify(body);
  if (json) {
    opts.headers["content-type"] = multipart ? multipart.headers.get("content-type") : "application/json";
    opts.headers["content-length"] = Buffer.byteLength(json);
  }
  return new Promise((resolve, reject) => {
    const started = Date.now(),
      transport = tls ? https : http;
    const req = transport.request(url, opts, (res) => {
      const chunks = [];
      let length = 0;
      res.on("data", (chunk) => {
        length += chunk.length;
        if (length > (route.download ? 8 << 20 : deadline && !route.assess ? 65536 : 4 << 20)) res.destroy(Error());
        else chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("end", () => {
        let value;
        try {
          value =
            route.download && res.statusCode === 200
              ? Buffer.concat(chunks)
              : length
                ? JSON.parse(Buffer.concat(chunks))
                : null;
        } catch {
          value = { message: "Non-JSON response omitted." };
        }
        const status = res.statusCode;
        const problem = route.requestHeaders?.accept &&
          require("./api-studio").problemFormat(opts.headers.accept, res.headers["content-type"], status, value);
        let assessment;
        if (typeof route.assess === "function") {
          try {
            assessment = route.assess(status, value, problem);
          } catch {
            assessment = "envelope";
          }
        }
        if (status >= 300)
          value = {
            error: {
              code: String((!problem && value?.error?.code) || "HTTP_" + status)
                .replace(/[^a-z0-9_]/gi, "")
                .slice(0, 60),
            },
          };
        resolve({ duration: Date.now() - started, status, body: value,
          ...(assessment && { assessment }), ...(problem && { problem }) });
      });
    });
    req.on("error", reject);
    req.setTimeout(18000, () => req.destroy(Error()));
    req.end(json);
  });
}
async function cliRun(root, env, cmd, args, input) {
  const task = execute(cmd, args, {
    cwd: root,
    env: require("./operation-runtime").runtimeEnvironment(env),
    timeout: 120000,
    maxBuffer: 2 << 20,
  });
  task.child.stdin.on("error", () => {}).end(input || "");
  try {
    return (await task).stdout.trim();
  } catch {
    fail(
      "The maintenance command failed. Check scope, dependencies, credentials and the current state before retrying.",
    );
  }
}
// Only trusted projects already opened by this console can advertise an
// issuer. Revalidate the live managed process and configuration on each call.
// Selection and session credentials are both ephemeral.
// Capability flags only. Policy key material never leaves the service environment.
function accountFeatures(design, environment, consoleOrigin, root) {
  if (design.enterprise || !environment.KIMEPOP_ACCOUNT_POLICY) return null;
  if (
    design.runtime !== "go" &&
    (design.runtime !== "node" ||
      !["mysql", "postgres", "sqlite", "mongodb"].includes(design.nodeDatabase) ||
      !require("../commands/upgradeIam").supportsPolicy(root))
  )
    return null;
  try {
    const policy = JSON.parse(environment.KIMEPOP_ACCOUNT_POLICY);
    if (!object(policy)) return null;
    const key = policy.mfaKey ?? policy.MFAKey;
    const origin = policy.passkeyOrigin || policy.PasskeyOrigin;
    const totp = typeof key === "string" && Buffer.from(key, "base64").length === 32;
    const factorStatus =
      design.runtime === "node" ||
      (totp &&
        safeFile(root, "internal/application/factor.go").includes('"totp-replace"') &&
        safeFile(root, "internal/core/auth_http.go").includes('"security"'));
    return {
      factorStatus,
      totp,
      passkey: !!origin,
      passkeyReady: origin === consoleOrigin && /^https:\/\/localhost(:\d+)?$/.test(origin),
    };
  } catch {
    return null;
  }
}
// Only the WebAuthn options needed by the browser cross the gateway. Do not
// let an issuer request extensions, cross-device hints or a different RP.
function browserOptions(options, register) {
  if (
    !object(options) ||
    typeof options.challenge !== "string" ||
    !/^[A-Za-z0-9_-]{16,512}$/.test(options.challenge)
  )
    fail("Invalid passkey challenge.");
  const base = { challenge: options.challenge, timeout: 120000 };
  if (!register) {
    if (options.rpId !== "localhost" || options.userVerification !== "required")
      fail("Unexpected passkey policy.");
    return { ...base, rpId: options.rpId, userVerification: "required" };
  }
  const { rp, user, authenticatorSelection: selection, pubKeyCredParams } = options;
  if (
    rp?.id !== "localhost" ||
    selection?.userVerification !== "required" ||
    selection?.residentKey !== "required" ||
    !Array.isArray(pubKeyCredParams) ||
    typeof user?.name !== "string" ||
    typeof user.id !== "string"
  )
    fail("Unexpected passkey enrollment.");
  return {
    ...base,
    rp: { id: rp.id, name: rp.id },
    user: { id: user.id, name: user.name, displayName: user.name },
    pubKeyCredParams: pubKeyCredParams.map(({ type, alg }) => ({ type, alg })),
    authenticatorSelection: {
      residentKey: "required",
      requireResidentKey: true,
      userVerification: "required",
    },
    attestation: "none",
  };
}
const instances = new Set();
function compatibleIssuers(root, design, environment, consoleOrigin, consumer, deployment, membership) {
  const result = [];
  if (
    membership?.invalid ||
    design.enterprise ||
    environment.AUTH_MODE !== "jwt" ||
    Buffer.byteLength(environment.JWT_SECRET || "") < 32
  )
    return result;
  for (const other of instances) {
    try {
      // Two extracted workspaces may have identically named issuers and
      // local settings. A matching credential does not choose the service.
      if (membership?.owner && other.root !== path.join(path.dirname(root), membership.owner)) continue;
      const address = other.origin();
      if (
        !address ||
        other.root === root ||
        !/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(address) ||
        !safeFile(other.root, ".kimepop/consumer-permissions.json")
      )
        continue;
      const values = other.env();
      const fields = [
        "AUTH_MODE",
        "JWT_ISSUER",
        "JWT_AUDIENCE",
        "TENANT_ID",
        "SERVICE_PURPOSE",
        "KIMEPOP_TENANT_MODE",
      ];
      if (fields.some((k) => (values[k] || "") !== (environment[k] || ""))) continue;
      const expected = Buffer.from(environment.JWT_SECRET),
        actual = Buffer.from(values.JWT_SECRET || "");
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) continue;
      const { design: identity, deployment: identityDeployment, membership: peer } = other.read();
      if (peer?.invalid || (membership?.owner && peer?.owner !== membership.owner)) continue;
      if (!require("./tenant-identity").linked(root, design, deployment, identityDeployment)) continue;
      const prefix = values.API_PREFIX || "/api/v1";
      const goForNode = identity.runtime === "go" && design.runtime === "node";
      const account = accountFeatures(identity, values, consoleOrigin, other.root);
      if (values.KIMEPOP_ACCOUNT_POLICY && !account) continue;
      if ((consumer.reviewGrants?.length || consumer.staleReviewPolicy) && !account) continue;
      // A Go resource server must be able to confirm Node sessions against
      // the live issuer, including revocations. Never offer legacy JWT-only IAM.
      const nodeForGo = identity.runtime === "node" && design.runtime === "go" && !!account;
      if (identity.enterprise || (identity.runtime !== design.runtime && !goForNode && !nodeForGo)) continue;
      const directory = catalogue(other.root, identity, prefix);
      if (!directory.iam) continue;
      const database = (env, d) =>
        d.runtime === "node" && d.nodeDatabase === "mongodb" ? env.MONGO_URI : env.DATABASE_URL;
      if (!database(values, identity) || database(values, identity) === database(environment, design))
        continue;
      if (goForNode || account || deployment || consumer.fieldGrants?.length || consumer.staleFieldPolicy ||
          consumer.reviewGrants?.length || consumer.staleReviewPolicy) {
        if (
          (goForNode && !["postgres", "sqlite", "mysql", "mongodb"].includes(identity.database)) ||
          !environment.JWT_ISSUER?.trim() ||
          !environment.JWT_AUDIENCE?.trim() ||
          !database(environment, design)
        )
          continue;
        const driver = (d) => (d.runtime === "go" ? d.database : d.nodeDatabase);
        if (driver(design) === driver(identity)) {
          // Reject two names for one SQLite file or network database.
          if (driver(design) === "sqlite") {
            const a = fs.statSync(path.resolve(root, environment.DATABASE_URL));
            const b = fs.statSync(path.resolve(other.root, values.DATABASE_URL));
            if (a.ino === b.ino && a.dev === b.dev) continue;
          } else {
            const location = (env, d, folder) => {
              const profile = require("./database").details(driver(d), database(env, d), folder, d.runtime);
              const host = profile.host.toLowerCase();
              return [
                ["127.0.0.1", "localhost", "[::1]"].includes(host) ? "loopback" : host,
                profile.port,
                profile.database.toLowerCase(),
              ].join("/");
            };
            if (location(environment, design, root) === location(values, identity, other.root)) continue;
          }
        }
        if (!require("./tenant-identity").covers(other.root, identity.runtime, consumer, safeFile)) continue;
      }
      if (!result.some((i) => i.address === address))
        result.push({
          id: other.id,
          name: identity.name,
          runtime: identity.runtime,
          address,
          prefix,
          account,
        });
    } catch {
      /* An inaccessible or malformed identity service cannot be selected. */
    }
  }
  return result;
}
module.exports = function admin({
  root,
  cli,
  read,
  env,
  origin,
  hasSwagger,
  readOpenAPI,
  stateDir,
  fileBody,
  bindIssuer,
  deployment,
  settings,
  archiveSource,
  recoverEvents,
}) {
  root = fs.realpathSync(root);
  const activity = require("./activity")(stateDir, root);
  const archive = require("./receipt-archive")(stateDir, activity);
  const instance = { root, read, env, origin, id: randomUUID() };
  instances.add(instance);
  let challenge = null,
    session = null,
    linked = null;
  function clearLink() {
    instance.consumer = null;
    challenge = session = linked = null;
  }
  const attempts = new Map();
  async function handle(d) {
    if (!object(d)) fail("Choose an administration action.");
    const { action, id } = d;
    if (action === "status") {
      const receipt = attempts.get(id) || activity.entries().list.findLast((e) => e.id === id);
      if (!receipt) fail("No receipt. Check the saved state before retrying.");
      if (receipt.state === "pending" && !attempts.has(id)) return { ...receipt, state: "unknown" };
      return receipt;
    }
    if (action === "activity") return activity.inspect();
    if (action === "verify-checkpoint") return activity.verify(d.checkpoint);
    const { design, revision, membership } = await read({ recordAccess: true, background: true }),
      environment = await env(),
      host = origin();
    const prefix = environment.API_PREFIX || "/api/v1",
      go = design.runtime === "go";
    const info = catalogue(root, design, prefix);
    const configured = !info.iam && !design.enterprise && environment.KIMEPOP_IAM_ORIGIN;
    const issuers =
      !info.iam && !configured && (linked || action === "describe" || action === "link")
        ? compatibleIssuers(root, design, environment, d.consoleOrigin, info, deployment, membership)
        : [];
    if (
      linked &&
      (instance.consumer !== host ||
        !issuers.some(
          (i) =>
            i.id === linked.id &&
            i.address === linked.address &&
            i.prefix === linked.prefix &&
            i.runtime === linked.runtime,
        ))
    ) {
      clearLink();
    }
    // The running process has one session verifier. Multiple project tabs
    // may share that process, but a separate console has no authority to
    // replace a link it does not own. A stopped consumer ends that link.
    const linkedElsewhere =
      !!host &&
      !info.iam &&
      [...instances].some(
        (other) => other !== instance && other.consumer === host && other.origin() === host,
      );
    const external = configured || linked?.address;
    if (external && !/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(external))
      fail("Use a loopback KIMEPOP_IAM_ORIGIN.");
    const issuer = external || host;
    const account = info.iam
      ? accountFeatures(design, environment, d.consoleOrigin, root)
      : issuers.find((i) => i.id === linked?.id)?.account;
    if (info.iam)
      info.grants = [...new Set([...info.grants, ...require("../utils/consumerPermissions")(root)])].sort();
    const nodeGuard =
      go || safeFile(root, "src/core/builders/buildMakeRepository.js").includes("function reviewedVersion(");
    if (session?.host !== host || session?.issuer !== issuer) session = null;
    const dev =
      environment.AUTH_MODE === "dev" ||
      (!go && !environment.AUTH_MODE && environment.NODE_ENV !== "production");
    // A review in another tab must stop if the operator, service or tenant changed.
    // This value never grants access. The service authorizes each actual request.
    const archiveScope = digest(
      JSON.stringify([
        instance.id,
        session?.ref,
        host,
        issuer,
        environment.TENANT_ID,
        environment.SERVICE_PURPOSE,
        environment.JWT_AUDIENCE,
      ]),
    );
    if (d.archiveScope !== undefined && d.archiveScope !== archiveScope)
      fail("The service session changed. Reload this page and review the action again.");
    if (action === "describe" && d.permissionExamples === true && !deployment && !membership?.invalid)
      require("./permission-example").annotate(info, design);
    if (action === "explainPermission" || action === "permissionMatrix") {
      if (deployment || membership?.invalid || !revision || revision !== d.revision || archiveScope !== d.archiveScope)
        fail("The service or session changed. Refresh API documentation.");
      const context = { root, design, info, prefix, revision };
      return action === "permissionMatrix"
        ? require("./permission-matrix").matrix(context, d)
        : require("./permission-example").explain(context, d);
    }
    // The service source revision excludes the parent workspace manifest.
    // Bind its complete ownership snapshot when exporting a saved member.
    const nodeDocs = design.runtime === "node" && !deployment && !membership?.invalid &&
      (action === "describe" || action === "exportDocs");
    const manifest = nodeDocs && membership &&
      require("./service-workspace").membership(root, design, true, true)?.manifest;
    const documentationScope = manifest ? digest(archiveScope + manifest) : undefined;
    const documentationPrefix = nodeDocs && (!membership || documentationScope) &&
      design.modules.length && /^[a-z][a-z0-9._-]{0,62}$/i.test(design.name) &&
      typeof prefix === "string" && prefix.length <= 256 &&
      /^(\/[a-z0-9_-]+)+$/i.test(prefix) && !/^\/docs(\/|$)/i.test(prefix) && prefix;
    if (action === "exportDocs") {
      if (!documentationPrefix || d.prefix !== documentationPrefix || d.documentationScope !== documentationScope ||
          d.archiveScope !== archiveScope || !revision || revision !== d.revision ||
          Object.keys(d).some(key => !["action", "prefix", "revision", "archiveScope", "documentationScope", "consoleOrigin"].includes(key)))
        fail("Refresh API documentation for the selected Node.js service and session.");
      const result = await require("./node-docs").prepare({ root, design, revision, prefix }, d);
      const latest = await handle({ action: "describe", consoleOrigin: d.consoleOrigin, archiveScope });
      if (latest.revision !== revision || latest.documentationPrefix !== prefix ||
          latest.documentationScope !== documentationScope)
        fail("The project changed. Refresh API documentation.");
      return result;
    }
    const exporting = action === "exportClient" || action === "contractTools";
    const clientExports = go && (action === "describe" || exporting) &&
      require("./client-export").available({ root, cli, design, membership, deployment });
    const nodeContracts = design.runtime === "node" && (action === "describe" || action === "contractTools") &&
      !deployment && !membership && design.modules.length > 0 && !fs.existsSync(path.join(root, "service.json"));
    if (exporting) {
      const compile = action === "contractTools";
      if (!clientExports && !(compile && nodeContracts)) fail("Open a standalone Go service with saved modules to export clients.");
      if (d.archiveScope !== archiveScope || !revision || d.revision !== revision)
        fail("Refresh API documentation for the selected project and session.");
      const current = session;
      const tool = compile ? require("./contract-tools") : require("./client-export");
      const compiler = nodeContracts ? [process.env.KIMEPOP_GO || "kimepop-go"] : cli;
      const result = await tool.prepare({ root, cli: compiler, design, revision }, d);
      const latest = await read({ recordAccess: true, background: true });
      if (latest.revision !== revision || latest.membership || current !== session || host !== origin())
        fail("The project or session changed. Refresh API documentation.");
      return result;
    }
    if (action === "readOpenAPI") {
      if (
        d.archiveScope !== archiveScope || !revision || d.revision !== revision ||
        !host || !hasSwagger?.(host) || !readOpenAPI ||
        Object.keys(d).some((key) => !["action", "archiveScope", "revision", "consoleOrigin"].includes(key))
      ) fail("Refresh API documentation for the selected running service.");
      const result = await readOpenAPI(revision);
      if (host !== origin() || !hasSwagger(host) || (await read({ background: true })).revision !== revision)
        fail("The project changed. Refresh API documentation.");
      return result;
    }
    if (action === "report" && design.modules.some(m => m.name === d.module && m.staleConditions))
      fail("Field conditions differ from the installed service. Upgrade if needed, regenerate and restart before reading or changing records.");
    if (action === "describe")
      return {
        ...info,
        ...(clientExports && { clientExports: true }),
        ...(nodeContracts && { contractTools: true }),
        ...(documentationPrefix && { documentationPrefix, documentationScope }),
        ...(d.report === true ? { reportSource: { name: design.name, runtime: design.runtime, prefix } } : {}),
        ...(membership ? { membership } : {}),
        archiveScope,
        issuers: linkedElsewhere ? [] : issuers,
        linkedElsewhere,
        linked: !!linked,
        issuerRuntime: linked?.runtime,
        scope: digest(environment.KIMEPOP_TENANT_MODE === "isolated" ? stateDir : root).slice(0, 24),
        revision,
        host,
        ...(host && hasSwagger?.(host) ? { swagger: true } : {}),
        dev,
        ...(settings?.oidcStatus?.() && { oidc: true }),
        ...(go && design.enterprise && ["sqlite", "postgres"].includes(design.database) && !deployment &&
          process.env.KIMEPOP_GUI_TENANT_OPERATIONS && { tenantOperations: true }),
        ...(design.modules.some(m => m.reviewGrants?.length || m.staleReviewPolicy) ? {
          reviewSetup: {
            needsSession: !account && !configured,
            stale: design.modules.filter(m => m.staleReviewPolicy).map(m => m.name),
          },
        } : {}),
        nodeGuard,
        external: external || null,
        authenticated: !!session,
        local: !!session?.refresh,
        nodeAccountUpgrade: !go && info.iam && !require("../commands/upgradeIam").ready(root),
        nodeConsumerUpgrade:
          !go &&
          !info.iam &&
          (!safeFile(root, "src/middleware/authenticate.js").includes("KIMEPOP_CONSOLE_IAM") ||
            !safeFile(root, "src/core/iam/sessionIssuer.js")),
        totp: !!account?.totp,
        factorStatus: !!account?.factorStatus,
        passkeyReady: !!account?.passkeyReady,
        account: account && session?.refresh ? { ...account, ref: session.ref } : null,
        tenant: environment.TENANT_ID || "",
        audience: environment.JWT_AUDIENCE || "",
        purpose: environment.SERVICE_PURPOSE || "",
        seedReady:
          info.iam &&
          !dev &&
          Buffer.byteLength(environment.JWT_SECRET || "") >= 32 &&
          (go || design.nodeDatabase === "mongodb" || !!environment.KIMEPOP_ACCOUNT_POLICY),
      };
    if (d.revision !== revision) fail("The project changed. Reopen it before continuing.");
    if (action === "studio-endpoint") {
      const found = info.routes.find((r) => r.module === d.module &&
        r.method + " /api/v1" + r.path.slice(prefix.length) === d.route);
      if (!found) fail("The selected endpoint changed. Refresh the workspace and choose again.");
      return { route: found.id, module: found.module };
    }
    if (action === "studio") {
      if (d.archiveScope !== archiveScope) fail("Reload API testing to use the active service session.");
      if ((info.iam || external) && dev)
        fail("Disable development authentication and restart the server before using IAM.");
      const current = session;
      const hidden = (route) => {
        const owner = design.modules.find((m) => m.name === route.module);
        if (owner?.staleConditions)
          fail("Field conditions differ from the installed service. Upgrade if needed, regenerate and restart before reading or changing records.");
        // Reusable checks cannot assume the current record will match later.
        const names = protectedFields(owner?.fields);
        for (const f of owner?.fields || [])
          if (f.conditionalVisibility || f.options?.visibleWhen) names.add(f.name);
        return names;
      };
      return require("./api-studio").studio({
        info, stateDir, host, dev, revision, token: current?.token, hidden, buildPath, redact: redactResponse,
        // The library contains local test definitions and aggregate verdicts only.
        // The process, operator and source revision are checked on every run.
        scope: digest(JSON.stringify([root, environment.TENANT_ID, environment.SERVICE_PURPOSE,
          environment.JWT_ISSUER, environment.JWT_AUDIENCE])),
        privateResponse(value, route) {
          return containsProtected(value, hidden(route), true);
        },
        read: (request, token, deadline) => localApi(host, environment, request, undefined, token, undefined, deadline),
        check() {
          if (session !== current || origin() !== host || read().revision !== revision)
            fail("The service or session changed. Refresh API testing.");
        },
      }, d);
    }
    if (action === "role-grants") {
      if (!info.iam || !session?.refresh || !host || dev || external || design.enterprise ||
          d.archiveScope !== archiveScope || revision !== d.revision || membership?.invalid)
        fail("Sign in to the current IAM service as an administrator.");
      const current = session;
      return require("./grant-inspector").inspect({
        prefix, info, design, path: buildPath,
        deployment: { tenant: environment.TENANT_ID || "", purpose: environment.SERVICE_PURPOSE || "" },
        async get(path) {
          const result = await localApi(host, environment, { method: "GET", path }, undefined, current.token)
            .catch(() => null);
          if (result?.status !== 200 || result.body?.success !== true)
            fail("Could not verify this role. Check the current administrator account and service.");
          return result.body.data;
        },
        check() {
          const latest = read();
          if (session !== current || origin() !== host || latest.revision !== revision ||
              latest.membership?.invalid || latest.membership?.owner !== membership?.owner)
            fail("The active account or service changed. Reopen the role list.");
        },
      }, d);
    }
    if (action === "archive-review") return { archive: archive.review() };
    if (action === "archive-submit") return archive.submit(d);
    if (action === "archive-verify") return archive.verify(d);
    if (action === "disconnect") {
      session = null;
      return { status: 200 };
    }
    if (action === "link" || action === "unlink") {
      if (linkedElsewhere || (action === "unlink" && !linked))
        fail("Change the identity connection in the console that created it.");
      if (session || !host || !d.confirmed)
        fail("Start the consumer and sign out before changing identity providers.");
      if (action === "link") {
        const match = issuers.find((i) => i.id === d.issuer);
        if (!match)
          fail("Choose a running IAM service with matching issuer, audience and signing credentials.");
        if (match.account) {
          const guard = go ? "internal/core/session_issuer.go" : "src/middleware/authenticate.js";
          if (!safeFile(root, guard).includes("KIMEPOP_CONSOLE_IAM"))
            fail("Upgrade the consumer before connecting a session-bound issuer.");
          // The parent manifest is outside the consumer's source revision.
          // Restoring it after a mismatch requires an explicit link again.
          const sameOwner = (placement) => {
            if (!placement?.invalid && placement?.owner === membership?.owner) return true;
            if (linked === match) clearLink();
            return false;
          };
          const check = async (token) => {
            if (linked !== match || origin() !== host) return null;
            const current = read();
            if (!sameOwner(current.membership) || current.revision !== revision) return null;
            const options = compatibleIssuers(
              root,
              current.design,
              await env(),
              d.consoleOrigin,
              info,
              deployment,
              current.membership,
            );
            const selected = options.find(
              (i) =>
                i.id === match.id &&
                i.address === match.address &&
                i.prefix === match.prefix &&
                i.runtime === match.runtime &&
                i.account,
            );
            if (!selected) return null;
            const result = await localApi(
              match.address,
              {},
              {
                method: "GET",
                path: match.prefix + "/auth/me",
              },
              undefined,
              token,
              undefined,
              2200,
            );
            if (linked !== match || origin() !== host) return null;
            // Recheck only placement after the issuer round trip. Tenant
            // deployments have an independent binding outside services.json.
            if (
              !deployment &&
              !sameOwner(require("./service-workspace").membership(root, current.design, !!membership))
            )
              return null;
            if (result.status !== 200 || result.body?.success !== true) return null;
            const data = result.body.data;
            if (!data?.user?.userId || !Array.isArray(data.permissions)) return null;
            return { user: redact(data.user), permissions: data.permissions };
          };
          if (!bindIssuer?.(check))
            fail(
              "Use a supported managed consumer with explicit JWT issuer and audience, or configure an issuer origin.",
            );
        } else bindIssuer?.(null);
        instance.consumer = host;
        linked = match;
      } else {
        bindIssuer?.(null);
        clearLink();
      }
      return { status: 200 };
    }
    const enterprise = go && design.enterprise;
    if (action === "tenantShow" && enterprise)
      return JSON.parse(await cliRun(root, environment, "go", ["run", ".", "tenant-show"]));
    let write, description, oneTime;
    if (action === "tenantConfig" && enterprise) {
      if (
        !object(d.profile) ||
        !d.profile.tenant ||
        !d.profile.service ||
        d.profile.tenant !== environment.TENANT_ID ||
        d.profile.service !== environment.JWT_AUDIENCE
      )
        fail("The tenant and service must match your environment.");
      const { state, recordLimit, retentionDays, displayName, operator, reason, roles } = d.profile;
      const label = /^[a-z][a-z0-9_-]{0,63}$/i;
      if (
        !["active", "suspended", "deactivated"].includes(state) ||
        typeof displayName !== "string" ||
        Buffer.byteLength(displayName) > 128 ||
        typeof operator !== "string" ||
        !label.test(operator) ||
        typeof reason !== "string" ||
        !/^[a-z0-9][a-z0-9_./-]{2,79}$/i.test(reason) ||
        ![recordLimit, retentionDays].every((v) => Number.isSafeInteger(v) && v >= 0) ||
        retentionDays > 36500
      )
        fail(
          "Use a short operator ID, a change reference of 3–80 characters, and retention up to 36,500 days.",
        );
      if (
        !object(roles) ||
        Object.keys(roles).length > 100 ||
        Object.entries(roles).some(
          ([name, values]) =>
            !label.test(name) ||
            !Array.isArray(values) ||
            values.length < 1 ||
            values.length > 128 ||
            values.some(
              (key) =>
                typeof key !== "string" ||
                key.split(":").length !== 2 ||
                !key.split(":").every((v) => label.test(v)),
            ),
        )
      )
        fail("Use named roles with explicit resource:action grants.");
      const { minimumRetentionDays, placeHold, releaseHold } = d.profile;
      if (minimumRetentionDays !== undefined &&
          (!Number.isSafeInteger(minimumRetentionDays) || minimumRetentionDays < 0 || minimumRetentionDays > 36500))
        fail("Minimum preservation must be between 0 and 36,500 days.");
      if (placeHold !== undefined && (
        releaseHold !== undefined || !object(placeHold) ||
        Object.keys(placeHold).some(k => !["reference", "module", "id"].includes(k)) ||
        typeof placeHold.reference !== "string" || !/^[a-z0-9][a-z0-9_./-]{2,79}$/i.test(placeHold.reference) ||
        typeof placeHold.id !== "string" || !placeHold.id.trim() || placeHold.id !== placeHold.id.trim() ||
        /[\u0000-\u001f]/.test(placeHold.id) || Buffer.byteLength(placeHold.id) > 256 ||
        !design.modules.some(m => m.domain !== "iam" && m.name === placeHold.module && label.test(m.name))
      )) fail("Choose a business module, a record ID and a unique hold reference.");
      const current = JSON.parse(await cliRun(root, environment, "go", ["run", ".", "tenant-show"]));
      if (
        current.profile.state === "deactivated" ||
        (!current.profile.version && state !== "active") ||
        d.profile.version !== current.profile.version + 1
      )
        fail("The tenant changed. Refresh the profile.");
      const profile = { ...current.profile };
      for (const k of [
        "tenant",
        "service",
        "operator",
        "reason",
        "state",
        "version",
        "displayName",
        "recordLimit",
        "retentionDays",
        "roles",
      ])
        profile[k] = d.profile[k];
      if (minimumRetentionDays !== undefined) profile.minimumRetentionDays = minimumRetentionDays;
      const holds = profile.holds || [];
      if (placeHold) {
        if (holds.length >= 256 || holds.some(h => h.reference === placeHold.reference))
          fail("Check the hold limit and use a new hold reference.");
        profile.holds = [...holds, placeHold];
      }
      if (releaseHold !== undefined) {
        const target = holds.find(h => h.reference === releaseHold);
        if (!target || !target.placedBy || target.placedBy.toLowerCase() === operator.toLowerCase())
          fail("A different operator must release an existing hold.");
        profile.holds = holds.filter(h => h !== target);
        profile.releaseHolds = [releaseHold];
      }
      description = "Tenant profile · " + profile.state;
      write = async () => {
        await cliRun(root, environment, "go", ["run", ".", "tenant-config"], JSON.stringify(profile));
        return { status: 200 };
      };
    } else if (action === "seed" && info.iam) {
      if (!go && design.nodeDatabase !== "mongodb" && !environment.KIMEPOP_ACCOUNT_POLICY)
        fail("Configure an account policy in Environment before setting up SQL IAM.");
      if (
        dev ||
        Buffer.byteLength(environment.JWT_SECRET || "") < 32 ||
        !(!go && design.nodeDatabase === "mongodb" ? environment.MONGO_URI : environment.DATABASE_URL) ||
        (!go && environment.AUTH_MODE !== "jwt")
      )
        fail("Choose JWT authentication and configure a signing secret of at least 32 bytes and a database.");
      if (
        typeof d.email !== "string" ||
        !/^\S+@\S+\.\S+$/.test(d.email) ||
        typeof d.password !== "string" ||
        /[\r\n\0]/.test(d.password) ||
        d.password.length < 12 ||
        d.password.length > 256
      )
        fail("Use a valid email and a password of 12–256 characters.");
      description = "Bootstrap administrator";
      write = async () => {
        await cliRun(
          root,
          { ...environment, IAM_ADMIN_EMAIL: d.email },
          go ? "go" : process.execPath,
          go ? ["run", ".", "seed-iam"] : [path.join(__dirname, "iam-bootstrap.js")],
          d.password + "\n",
        );
        return { status: 201 };
      };
    } else {
      if (!host) fail("Start this project's server first.");
      if ((info.iam || external) && dev)
        fail("Disable development authentication and restart the server before using IAM.");
      if (action === "report") {
        if (!session || dev || d.archiveScope !== archiveScope)
          fail("Use an authenticated account and refresh reports.");
        // Same issuer and user identifiers can exist on a different database.
        // Bind the book to the source used by the live process, not just the
        // selected profile. Never adopt unscoped reports on a guessed source.
        const source = archiveSource?.();
        const sourceMatches = () => {
          try {
            return (
              source &&
              source === archiveSource() &&
              source ===
                require("./service-archive").sourceScope({
                  root,
                  design,
                  settings,
                  deployment,
                  environment,
                })
            );
          } catch {
            return false;
          }
        };
        if (!sourceMatches()) fail("Check the database profile and restart the server before using reports.");
        const current = session;
        const mod = info.modules.find((m) => m.name === d.module);
        const route =
          mod && info.routes.find((r) => r.module === mod.name && r.path === mod.base && r.method === "GET");
        // These labels only partition local files. Each operation must first pass
        // the service's list authorization with this same token, including exports.
        let owner;
        try {
          const claims = JSON.parse(Buffer.from(current.token.split(".")[1], "base64url"));
          const user = claims.userId ?? claims.sub;
          if (typeof user === "string" && user.trim())
            owner = digest(
              JSON.stringify([
                source,
                environment.TENANT_ID,
                environment.SERVICE_PURPOSE,
                environment.JWT_ISSUER,
                environment.JWT_AUDIENCE,
                claims.iss,
                claims.sub,
                claims.principalType,
                claims.kpTenant,
                claims.kpPurpose,
                claims.tenant,
                claims.purpose,
                claims.aud,
                user,
              ]),
            );
        } catch {}
        const started = Date.now();
        return require("./reports")(
          {
            stateDir,
            mod,
            route,
            owner,
            scope: archiveScope,
            check() {
              if (
                session !== current ||
                origin() !== host ||
                read().revision !== revision ||
                !sourceMatches()
              )
                fail("The service or session changed. Refresh saved reports.");
              if (Date.now() - started > 45000) fail("Reading the report took too long. Run again.");
            },
            async fetch(list, query) {
              const path = buildPath(list, {}, query);
              const response = await localApi(
                host,
                environment,
                { method: "GET", path },
                undefined,
                current.token,
              ).catch(() => fail("Could not read report data. Check the service or response size."));
              return redactResponse(
                response,
                protectedFields(design.modules.find((m) => m.name === mod.name)?.fields),
              );
            },
          },
          d,
        );
      }
      if (action === "record-files" || action === "record-download") {
        if ((!dev && !session) || d.archiveScope !== archiveScope)
          fail("Reload attachments with the active account.");
        const active = session;
        return require("./record-files")(info, d, async (route, params, download = false) => {
          if (!route) fail("Regenerate the file routes to continue.");
          const path = buildPath(route, params);
          const result = await localApi(
            host,
            environment,
            { method: "GET", path, download },
            undefined,
            active?.token,
          ).catch(() => fail("Could not read attachments. Check the running service."));
          if (session !== active || origin() !== host || read().revision !== revision)
            fail("Reload attachments with the active account.");
          return result;
        });
      }
      if (
        ["archive-service-review", "archive-service", "archive-service-verify", "recover-events"].includes(
          action,
        )
      ) {
        if (d.archiveScope !== archiveScope) fail("Reopen this record with the active session.");
        const group = info.modules.find((m) => m.name === d.module);
        if (!group?.idField || typeof d.recordId !== "string" || !allowedId.test(d.recordId))
          fail("Choose a service record first.");
        const route = info.routes.find(
          (r) =>
            r.method === "GET" &&
            r.module === d.module &&
            r.path === group.base + "/{" + group.idField + "}/audit/export",
        );
        const active = session;
        const target = { module: d.module, recordId: d.recordId, tenant: environment.TENANT_ID || "" };
        const serviceArchive = require("./service-archive");
        if (
          action === "archive-service-review" &&
          !require("./receipt-archive").provisioned(stateDir, target)
        )
          return { archive: null };
        const identity = (environment) =>
          serviceArchive.sourceScope({ root, design, environment, deployment, settings });
        const source = identity(environment);
        if (source !== archiveSource?.())
          fail("Restore the original database profile and restart the service.");
        const scope = digest(JSON.stringify([source, target]));
        const isCurrent = async () =>
          source === identity(await env()) &&
          source === archiveSource?.() &&
          session === active &&
          origin() === host &&
          read().revision === revision;
        const exportRecord =
          route &&
          (async () => {
            const path = buildPath(route, { [group.idField]: d.recordId });
            const result = await localApi(
              host,
              environment,
              { method: "GET", path },
              undefined,
              active.token,
            ).catch(() => fail("Service history could not be read. Check availability and response size."));
            if (!(await isCurrent())) fail("The application or session changed. Reopen this record.");
            return result;
          });
        if (action === "recover-events") {
          const model = design.modules.find((m) => m.name === group.name);
          if (!recoverEvents || dev || !active?.token || !exportRecord || !model || model.domain === "iam")
            fail("Sign in to the running application and select a module with audit export.");
          const save = recoverEvents({
            source,
            group,
            domain: model.domain,
            go,
            revision,
            id: d.id,
            version: d.version,
          });
          const snapshot = await exportRecord();
          if (!(await isCurrent())) fail("The application or session changed. Reopen this record.");
          return save(serviceArchive.notifications(snapshot, go, scope, active.token));
        }
        const response = await serviceArchive(
          {
            dir: stateDir,
            go,
            target,
            token: dev ? null : active?.token,
            scope,
            read: exportRecord,
          },
          d,
        );
        if (!(await isCurrent()))
          fail("The service or session changed. Reopen this record to check retention.");
        return response;
      }
      if (
        action === "permitted-routes" &&
        (!session || d.archiveScope !== archiveScope || !(info.iam || external))
      )
        fail("Sign in and reopen this page to check access.");
      if (action === "session-grants" && (
        !session?.refresh || d.archiveScope !== archiveScope || !host || dev ||
        (!info.iam && !linked) || membership?.invalid || design.enterprise
      ))
        fail("Sign in at this service and reopen My account.");
      if ((action === "me" || action === "permitted-routes" || action === "session-grants") &&
          (info.iam || external) && session) {
        const active = session;
        const response = await localApi(
          issuer,
          environment,
          { method: "GET", path: (linked?.prefix || prefix) + "/auth/me" },
          undefined,
          active.token,
        ).catch(() => fail("Could not load your account. Check availability or sign in again."));
        const current = read();
        if (session !== active || origin() !== host || current.revision !== revision ||
            current.membership?.owner !== membership?.owner || (linked && current.membership?.invalid))
          fail("The session or service changed. Reopen My account.");
        if (action === "me") return redact(response);
        // Never send a profile or unrelated grants to the register. The
        // review inbox may compare this caller's own ID with the visible
        // record. The running API still authorizes every call.
        const grants = response.body?.data?.permissions;
        if (
          response.status !== 200 ||
          response.body?.success !== true ||
          !Array.isArray(grants) ||
          !grants.every((grant) => typeof grant === "string")
        )
          fail("Could not verify your current access. Refresh your session or sign in again.");
        if (action === "session-grants") {
          if (current.membership?.invalid) fail("Reopen the account in a verified service.");
          return require("./grant-inspector").sessionGrants(d, response.body.data, info, design.name, {
            tenant: environment.TENANT_ID || "", purpose: environment.SERVICE_PURPOSE || "",
          });
        }
        const signed = new Set(grants);
        const covers = (permission) =>
          !!permission &&
          (signed.has("*") || signed.has(permission) || signed.has(permission.split(":")[0] + ":*"));
        // Expose only this actor's exact review grants for the one requested
        // module. The service must recheck the row, actor and deadline.
        let reviewGrants, reviewSubject;
        if (typeof d.reviewModule === "string") {
          const module = info.modules.find(m => m.name === d.reviewModule && m.domain !== "iam");
          const path = module && module.base + "/{" + module.idField + "}";
          const readable = module && ["GET " + path, "PATCH " + path + "/status"].every(id =>
            info.routes.some(route => route.id === id && route.module === module.name && covers(route.permission)));
          const source = readable && design.modules.find(m => m.name === module.name);
          reviewGrants = [...(source?.reviewGrants || []), ...(source?.escalationGrants || [])].filter(grant => signed.has(grant));
          const user = response.body.data.user;
          if (!dev && source?.reviewGrants?.length && reviewGrants.length &&
              typeof user?.userId === "string" && user.userId.trim() &&
              (user.principalType === "human" || user.principalType == null && reviewGrants.includes("workflow:human")))
            reviewSubject = user.userId;
        }
        return {
          ...(reviewGrants && { reviewGrants }),
          ...(reviewSubject && { reviewSubject }),
          ...(info.iam && !dev && !external && !design.enterprise && active.refresh && signed.has("*") &&
            { inspectRole: true }),
          ...(info.iam && !dev && !external && account && active.refresh && !current.membership?.invalid &&
            { temporaryAccess: temporary.permissions(environment, response.body.data) }),
          routes: info.routes
            .filter((r) => covers(r.permission) && (!r.contract?.read || covers(r.contract.read)))
            .map((r) => r.id),
        };
      }
      if (action === "bearer") {
        if (typeof d.token !== "string" || !/^[a-zA-Z0-9_.~-]{16,8192}$/.test(d.token))
          fail("Enter a valid access token.");
        session = { host, issuer, ref: randomUUID(), token: d.token };
        return { status: 200 };
      }
      const accountReads = [
        "sessions",
        "login-history",
        "devices",
        ...(account?.factorStatus ? ["security"] : []),
      ];
      const accountWrites = [
        "end-session",
        "logout-all",
        "totp-start",
        ...(account?.factorStatus ? ["totp-replace"] : []),
        "totp-confirm",
        "passkey-remove",
        "forget-device",
      ];
      if (Object.hasOwn(temporary.grantOperations, action)) {
        const active = session;
        if (!info.iam || !account || !active?.refresh || active.ref !== d.account ||
            d.archiveScope !== archiveScope || dev || external || membership?.invalid)
          fail("Sign in at the local IAM service and reopen Users.");
        const check = () => {
          const latest = read();
          if (session !== active || origin() !== host || latest.revision !== revision ||
              latest.membership?.invalid || latest.membership?.owner !== membership?.owner)
            fail("The issuer or account changed. Reopen Users.");
        };
        const plan = await temporary.prepare(d, {
          environment,
          users: info.modules.find((m) => m.name === "users" && m.domain === "iam")?.base?.slice(prefix.length),
          check,
          get: async (path) => {
            const result = await localApi(host, environment, { method: "GET", path: prefix + path },
              undefined, active.token).catch(() => fail("Could not check the active user."));
            if (result.status !== 200 || !result.body?.success)
              fail("Sign in and check access to the user directory.");
            return result.body.data;
          },
          post: (op, input, attempt) =>
            localApi(host, environment, { method: "POST", path: prefix + "/auth/" + op },
              input, active.token, attempt),
        });
        if (action === "review-access") return plan;
        description = "Temporary access · " + action;
        write = plan;
      } else if (["passkey-start", "passkey-login", "passkey-enroll", "passkey-confirm"].includes(action)) {
        if (!account?.passkeyReady) fail("Open the configured HTTPS console to use passkeys.");
        const active = session;
        const register = action === "passkey-enroll" || action === "passkey-confirm";
        const begin = action === "passkey-start" || action === "passkey-enroll";
        if (register ? !active?.refresh || d.account !== active.ref : !!active)
          fail("The signed-in account changed. Reopen the console.");
        const flow = challenge;
        const body = {};
        if (action === "passkey-start") {
          if (typeof d.email !== "string" || d.email.length > 254 || !/^\S+@\S+\.\S+$/.test(d.email))
            fail("Enter a valid email address.");
          body.email = d.email;
        } else if (action === "passkey-enroll") {
          if (typeof d.password !== "string" || !d.password || d.password.length > 256)
            fail("Enter the current password.");
          body.currentPassword = d.password;
        } else {
          if (
            !flow ||
            flow.id !== d.flow ||
            flow.register !== register ||
            flow.account !== active?.ref ||
            flow.host !== host ||
            flow.issuer !== issuer ||
            flow.origin !== d.consoleOrigin ||
            flow.revision !== revision ||
            Date.now() >= flow.until
          )
            fail("This passkey request expired or changed. Start again.");
          if (
            !object(d.credential) ||
            d.credential.type !== "public-key" ||
            !object(d.credential.response) ||
            JSON.stringify(d.credential).length > 131072
          )
            fail("The authenticator response is invalid.");
          // Authentication stays with the issuer. It verifies the bound account,
          // origin, challenge, signature, user verification and optional MFA.
          body.credential = d.credential;
          if (!register) body.email = flow.email;
        }
        if ((action === "passkey-login" || action === "passkey-enroll") && d.code) {
          if (typeof d.code !== "string" || d.code.length > 64) fail("Check the verification code.");
          body.code = d.code;
        }
        description = "Account · " + action;
        write = async () => {
          challenge = null;
          const result = await localApi(
            issuer,
            environment,
            { method: "POST", path: (linked?.prefix || prefix) + "/auth/" + action },
            body,
            active?.token,
            id,
          );
          if (result.status < 300) {
            if (session !== active) fail("Your session changed during passkey verification.");
            const data = result.body?.data;
            if (begin) {
              const publicKey = browserOptions(data?.publicKey, register);
              challenge = {
                id: randomUUID(),
                register,
                account: active?.ref,
                host,
                issuer,
                revision,
                origin: d.consoleOrigin,
                email: body.email,
                until: Date.now() + 120000,
              };
              oneTime = { publicKey, flow: challenge.id };
            } else if (register) {
              if (data?.registered !== true) fail("Could not verify passkey enrollment.");
            } else {
              if (!data?.accessToken || !data.refreshToken) fail("Could not confirm passkey sign-in.");
              session = {
                host,
                issuer,
                ref: randomUUID(),
                token: data.accessToken,
                refresh: data.refreshToken,
              };
            }
          }
          return { status: result.status, duration: result.duration };
        };
      } else if (accountReads.includes(action) || accountWrites.includes(action)) {
        const active = session;
        if (!account || !active?.refresh || !active.ref || d.account !== active.ref)
          fail("Sign in again and reopen My account before continuing.");
        const request = (method, operation, input) =>
          localApi(
            issuer,
            environment,
            {
              method,
              path: (linked?.prefix || prefix) + "/auth/" + operation,
            },
            input,
            active.token,
            method === "POST" ? id : undefined,
          );
        const inspect = async (operation) => {
          try {
            return await request("GET", operation);
          } catch {
            fail("Could not read your account. Check service availability and sign in again.");
          }
        };
        if (accountReads.includes(action)) return redact(await inspect(action));
        if (action.startsWith("totp-") && !account.totp) fail("The issuer has no authenticator policy.");
        if (action === "passkey-remove" && !account.passkey) fail("The issuer has no passkey policy.");
        if (
          ["passkey-remove", "totp-start", "totp-replace"].includes(action) &&
          (typeof d.password !== "string" || !d.password || d.password.length > 256)
        )
          fail("Enter the current password.");
        if (action === "totp-confirm" && (typeof d.code !== "string" || !/^\d{6}$/.test(d.code)))
          fail("Enter a six-digit code from the authenticator.");
        const body = {};
        const setup = action === "totp-start" || action === "totp-replace";
        if (setup) body.password = d.password;
        if (action === "totp-confirm" && account.factorStatus && d.expectedCodes !== undefined) {
          if (!Number.isSafeInteger(d.expectedCodes) || d.expectedCodes < 0 || d.expectedCodes > 10)
            fail("Check the remaining recovery codes.");
          body.expectedCodes = d.expectedCodes;
        }
        if (action === "passkey-remove") body.currentPassword = d.password;
        if (["totp-confirm", "passkey-remove", "totp-replace"].includes(action) && d.code) {
          if (typeof d.code !== "string" || d.code.length > 64) fail("Check the verification code.");
          body.code = d.code;
        }
        if (action === "forget-device") {
          if (typeof d.deviceId !== "string" || !allowedId.test(d.deviceId))
            fail("Select a registered device.");
          body.deviceId = d.deviceId;
        } else if (!setup) {
          // Check the exact signed-in account's session set again just before
          // committing. The service rechecks ownership in the write transaction.
          const snapshot = await inspect("sessions");
          const rows = snapshot.body?.data?.sessions;
          if (snapshot.status !== 200 || !Array.isArray(rows)) fail("Reload active sessions and try again.");
          const ids = rows.map((r) => r.sessionId).sort();
          if (action === "end-session") {
            if (typeof d.sessionId !== "string" || !ids.includes(d.sessionId))
              fail("This session is no longer active.");
            body.sessionId = d.sessionId;
          } else if (
            !Array.isArray(d.sessions) ||
            d.sessions.some((v) => typeof v !== "string") ||
            JSON.stringify([...d.sessions].sort()) !== JSON.stringify(ids)
          ) {
            fail("The active sessions changed. Review the current list before continuing.");
          } else if (account.factorStatus) body.expectedSessions = ids;
        }
        if (active !== session) fail("The signed-in account changed. Reopen My account.");
        description = "Account · " + action;
        write = async () => {
          const response = await request("POST", action, body);
          if (response.status === 200) {
            const data = response.body?.data;
            if (setup) {
              if (typeof data?.secret !== "string" || !/^[A-Z2-7]{32}$/.test(data.secret))
                fail("Invalid authenticator response.");
              oneTime = { setupKey: data.secret };
            } else if (action === "totp-confirm") {
              if (session === active) session = null;
              if (
                !Array.isArray(data?.recoveryCodes) ||
                data.recoveryCodes.length !== 10 ||
                data.recoveryCodes.some((code) => typeof code !== "string" || !/^[A-Z2-7]{26}$/.test(code))
              )
                fail("The authenticator response could not be verified.");
              oneTime = { recoveryCodes: data.recoveryCodes };
            } else if (action === "logout-all" || action === "passkey-remove") {
              if (session === active) session = null;
            } else if (action === "end-session") {
              const check = await inspect("me");
              if (check.status === 401 && session === active) session = null;
            }
          }
          return { status: response.status, duration: response.duration };
        };
      } else if (action === "reference-review" || action === "reference-save") {
        if (go || !nodeGuard || !fileBody || (!dev && !session) || d.archiveScope !== archiveScope)
          fail("Reopen this record on the upgraded service and sign in.");
        const group = info.modules.find(
          (m) => m.name === d.module && m.domain !== "iam" && m.attachmentReader,
        );
        const field = group?.fields.find(
          (f) => f.name === d.field && !f.array && ["file", "image", "document"].includes(f.type),
        );
        if (!group?.idField || !field || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field.name))
          fail("Choose a managed file field on an upgraded module.");
        const route = (method) =>
          info.routes.find(
            (r) =>
              r.module === group.name &&
              r.method === method &&
              r.path === group.base + "/{" + group.idField + "}",
          );
        const find = route("GET"),
          patch = route("PATCH"),
          active = session;
        if (!find || !patch) fail("This module needs read and update operations.");
        const path = buildPath(find, { [group.idField]: d.recordId });
        const { bytes, type } = fileBody(d.fileId);
        const sha256 = digest(bytes);
        if (d.sha256 !== sha256 || (field.type === "image" && !type.startsWith("image/")))
          fail("Check the file type and reviewed version.");
        const response = await localApi(
          host,
          environment,
          { method: "GET", path },
          undefined,
          active?.token,
        ).catch(() => fail("Could not load this record. Check the service and try again."));
        if (session !== active || origin() !== host || read().revision !== revision)
          fail("Reload this reference with the active account.");
        const record = response.body?.data;
        if (
          response.status !== 200 ||
          record?.[group.idField] !== d.recordId ||
          record.isArchived ||
          !Number.isSafeInteger(record.version) ||
          record.version < 1
        )
          fail("Check the record ID and your read permission.");
        if (action === "reference-save" && d.version !== record.version)
          fail("Record changed. Cancel and review the current record.");
        if (record[field.name] != null) fail("This field already has a value. Select an empty field.");
        if (action === "reference-review") return { version: record.version };
        const value = field.type === "document" ? { fileId: d.fileId, sha256 } : d.fileId;
        description = "Save file reference · " + group.name;
        write = async () => {
          const result = await localApi(
            host,
            environment,
            { method: "PATCH", path, emptyFile: field.name },
            { [field.name]: value, version: record.version },
            active?.token,
            id,
          );
          if (result.status === 200) {
            const row = result.body?.data;
            const after = row?.[field.name];
            if (
              row?.[group.idField] !== d.recordId ||
              (field.type === "document"
                ? after?.fileId !== d.fileId || after?.sha256 !== sha256
                : after !== value)
            )
              throw Error("Check the saved reference.");
          }
          return { status: result.status, duration: result.duration };
        };
      } else if (action === "upload") {
        const m = info.modules.find((m) => m.name === d.module && m.upload);
        if (!m || !fileBody) fail("Select a generated module with file uploads enabled.");
        if (!go && (d.archiveScope !== archiveScope || !d.sha256 || (!dev && !session)))
          fail("Reopen the file with the active account and review its version.");
        const route = info.routes.find(
          (r) => r.method === "POST" && r.path === m.base + "/{" + m.idField + "}/files",
        );
        const request = { ...route, path: buildPath(route, { [m.idField]: d.recordId }) };
        const { bytes, name, type } = fileBody(d.fileId);
        if (d.sha256 !== undefined && d.sha256 !== digest(bytes)) fail("Check the reviewed file version.");
        const form = new FormData();
        form.set("file", new Blob([bytes], { type }), name);
        description = route.id;
        write = () => localApi(host, environment, request, form, session?.token, id);
      } else if (action === "call") {
        const route = info.routes.find((r) => r.id === d.route);
        if (!route) fail("Choose a route from the current generated API.");
        // Bind privacy to the saved module, never to the caller's field list.
        const owner = design.modules.find((m) => m.name === route.module);
        if (owner?.staleConditions)
          fail("Field conditions differ from the installed service. Upgrade if needed, regenerate and restart before reading or changing records.");
        const hidden = protectedFields(owner?.fields);
        if (Object.keys(d.query || {}).some((key) => hidden.has(key)))
          fail("Use short, non-sensitive query values.");
        const request = { ...route, path: buildPath(route, d.params, d.query) };
        if (d.headers !== undefined) request.requestHeaders = require("./api-studio").requestHeaders(d.headers);
        if (route.method === "GET") {
          try {
            return redactResponse(
              await localApi(host, environment, request, undefined, session?.token),
              hidden,
            );
          } catch {
            fail("Read failed. Check service availability, TLS and response size.");
          }
        }
        if (!object(d.body)) fail("Enter a JSON object.");
        if (owner?.staleFieldPolicy && containsProtected(d.body, hidden))
          fail("Upgrade and regenerate the service, then restart it before writing restricted fields.");
        if (owner?.staleReviewPolicy && route.method === "PATCH" && route.path.endsWith("/status"))
          fail("Upgrade and regenerate the service, then restart it before submitting a review.");
        if (!nodeGuard && ["PATCH", "DELETE"].includes(route.method))
          fail("Upgrade the framework to enforce stale-write checks before changing records.");
        if (["users", "roles"].includes(route.module)) {
          const assignments = route.module === "roles" ? d.body.permissions : d.body.directPermissions;
          if (
            assignments !== undefined &&
            (!Array.isArray(assignments) ||
              assignments.some((key) => !info.grants.includes(key) || key.includes("*")))
          )
            fail("Choose explicit grants from the permission registry.");
        }
        description = route.id;
        const privateWrite = hidden.size && containsProtected(d.body, hidden);
        write = async () => {
          const result = await localApi(host, environment, request, d.body, session?.token, id);
          // An authored handler may echo protected input in an unrelated
          // message. Only acknowledge the outcome of a protected write.
          if (privateWrite) return { status: result.status, duration: result.duration, bodyWithheld: true };
          return hidden.size ? redactResponse(result, hidden) : result;
        };
      } else if (
        (info.iam || external) &&
        ["login", "logout", "refresh", "change-password"].includes(action)
      ) {
        if (action !== "login" && !session?.refresh) fail("Sign in with a local account first.");
        const body =
          action === "login"
            ? { email: d.email, password: d.password, ...(d.code ? { code: d.code } : {}) }
            : action === "change-password"
              ? {
                  currentPassword: d.currentPassword,
                  newPassword: d.newPassword,
                  ...(account?.factorStatus ? { code: d.code, expectedSessions: d.sessions } : {}),
                }
              : { refreshToken: session.refresh };
        description = "Authentication · " + action;
        write = async () => {
          const response = await localApi(
            issuer,
            environment,
            { method: "POST", path: (linked?.prefix || prefix) + "/auth/" + action },
            body,
            session?.token,
            id,
          );
          if (response.status < 300) {
            if (action === "login" || action === "refresh") {
              const { accessToken, refreshToken } = response.body?.data || {};
              if (!accessToken || !refreshToken)
                fail("Unexpected sign-in response. Check authentication settings.");
              session = { host, issuer, ref: randomUUID(), token: accessToken, refresh: refreshToken };
            } else session = null;
          }
          return {
            status: response.status,
            duration: response.duration,
            ...(action === "change-password"
              ? { sessionsRevoked: response.body?.data?.sessionsRevoked === true }
              : {}),
          };
        };
      } else fail("Unavailable administration action.");
    }
    if (!write || d.confirmed !== true || typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id))
      fail("Confirm the selected operation first.");
    if (attempts.has(id) || activity.entries().list.some((e) => e.id === id))
      fail("Operation already submitted. Check status.");
    const receipt = { id, description, state: "pending" };
    activity.append(receipt);
    attempts.set(id, receipt);
    if (attempts.size > 250) attempts.delete(attempts.keys().next().value);
    let response;
    try {
      response = await write();
      receipt.status = response.status;
      receipt.state =
        response.status < 300
          ? "complete"
          : response.status >= 400 && response.status < 500
            ? "rejected"
            : "unknown";
    } catch {
      receipt.state = "unknown";
    }
    activity.append(receipt);
    // No enrollment value enters the attempt cache, journal or status endpoint.
    return { ...redact(response), ...receipt, ...(oneTime ? { oneTime } : {}) };
  }
  handle.close = () => {
    instances.delete(instance);
    challenge = session = linked = null;
  };
  return handle;
};
Object.assign(module.exports, { catalogue, buildPath, redact, localApi });
module.exports.tenantConsumer = (root, design, input) =>
  require("./tenant-identity").match(instances, safeFile, catalogue, root, design, input);
