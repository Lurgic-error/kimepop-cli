const { STATUS_CODES } = require("node:http");

// Match explicit JSON media ranges only. A wildcard or quoted parameter
// must not silently change a client's response contract.
function requestsProblem(accept) {
  if (!accept || accept.includes('"')) return false;
  let plain = 0, issue = 0;
  for (const part of accept.split(",")) {
    const match = /^application\/(problem\+)?json(?:[ \t]*;[ \t]*q[ \t]*=[ \t]*(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?))?$/i.exec(part.trim());
    if (!match) continue;
    const quality = Number(match[2] ?? 1);
    if (match[1]) issue = Math.max(issue, quality);
    else plain = Math.max(plain, quality);
  }
  return issue > 0 && issue >= plain;
}

const issues = new Map([
  [400, ["VALIDATION_ERROR", "Check the request fields and body."]],
  [401, ["AUTHENTICATION_ERROR", "Authentication required"]],
  [403, ["AUTHORIZATION_ERROR", "Permission denied"]],
  [404, ["NOT_FOUND", "Not Found"]],
  [405, ["METHOD_NOT_ALLOWED", "Method Not Allowed"]],
  [409, ["CONFLICT", "The request conflicts with the current state."]],
  [412, ["PRECONDITION_FAILED", "Record precondition failed"]],
  [413, ["PAYLOAD_TOO_LARGE", "Payload too large"]],
  [415, ["UNSUPPORTED_MEDIA_TYPE", "Use a supported request format."]],
  [422, ["BUSINESS_RULE_ERROR", "The request does not meet the business rules."]],
  [428, ["PRECONDITION_REQUIRED", "A request precondition is required."]],
  [429, ["RATE_LIMITED", "Request budget exhausted"]],
  [500, ["SYSTEM_ERROR", "An unexpected error occurred."]],
  [502, ["EXTERNAL_SERVICE_ERROR", "The upstream service is unavailable."]],
  [503, ["SERVICE_UNAVAILABLE", "The service is unavailable."]],
]);

// Validation details may also contain error messages, private field names
// or submitted values. Only emit names from the mounted module's generated
// public read and write lists. Older and ambiguous schemas have no hints.
function publicFields(req, prefix, mongoose, details) {
  if (!req.user?.userId || !Array.isArray(details) || !details.length) return [];
  let fields;
  for (const model of Object.values(mongoose?.models || {})) {
    const schema = model?.schema?.$kimepopIntegration;
    if (typeof schema?.module !== "string" || !schema.module || !Array.isArray(schema.read) || !Array.isArray(schema.write)) continue;
    let route = prefix;
    let modules = req.app.locals.modules;
    for (const key of schema.module.split("/")) {
      const mod = modules && Object.hasOwn(modules,key) && modules[key];
      if (!mod?.basePath) { route = null; break; }
      route += "/" + mod.basePath;
      modules = mod.subModules;
    }
    if (!route || route.toLowerCase() !== req.baseUrl.toLowerCase()) continue;
    if (fields) return [];
    fields = schema;
  }
  if (!fields) return [];
  const names = new Set(details.slice(0,64).filter(name=>typeof name==="string"));
  return fields.write.filter(name=>names.has(name) && fields.read.includes(name))
    .map(name=>"/"+name.replaceAll("~","~0").replaceAll("/","~1"));
}

const parserStatus = new Map([
  ["entity.parse.failed", 400], ["request.size.invalid", 400],
  ["entity.too.large", 413], ["parameters.too.many", 413],
  ["charset.unsupported", 415], ["encoding.unsupported", 415],
]);

// Match mountModules' fallback when an older config omits the setting.
module.exports = function problemDetails(apiPrefix = "/api/v1", mongoose) {
  const prefix = typeof apiPrefix === "string" && apiPrefix.replace(/\/+$/, "").toLowerCase();
  const negotiated = new WeakSet();

  function respond(req, res, next) {
    if (!prefix || !requestsProblem(req.get("accept"))) return next();
    const path = req.path.toLowerCase();
    if (path !== prefix && !path.startsWith(prefix + "/")) return next();
    negotiated.add(req);
    const json = res.json;
    // Adapt only the final HTTP failure. Authorization, transactions,
    // request replay, audit and delivery receipts run with the original result.
    res.json = function (body) {
      const status = res.statusCode;
      if (status < 400 || status > 599 || body?.success !== false) return json.call(this, body);
      const [code, detail] = issues.get(status) || ["HTTP_ERROR", "The request failed."];
      const fields = status === 400 && body.error?.code === "VALIDATION_ERROR"
        ? publicFields(req, prefix, mongoose, body.error.details) : [];
      res.vary("Accept");
      res.type("application/problem+json");
      return json.call(this, { type:"about:blank", title:STATUS_CODES[status] || "Error", status, code, detail, fields });
    };
    next();
  }

  function parserFailure(error, req, res, next) {
    const status = parserStatus.get(error?.type);
    if (!negotiated.has(req) || !status || res.headersSent) return next(error);
    // The parser runs before requestContext. Never log or echo parser input.
    require("./requestCorrelation").ensureCorrelation(req, res);
    res.status(status).json({success:false});
  }

  return { respond, parserFailure };
};
