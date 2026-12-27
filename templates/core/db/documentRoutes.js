// HTTP concerns stay here. The journal and repository own the visibility
// check, attachment bytes, parent revision and access audit as one unit.
const { handleControllerError } = require("../builders/errors/controllerError");
const { AppError, SystemError, ValidationError } = require("../builders/errors/types");

function failure() {
  throw new ValidationError("Send one supported file in the multipart file field.");
}

// Never spool an unentitled request or parse an unbounded multipart body.
// Supported Node runtimes supply the standard Fetch multipart decoder.
async function multipart(req, res, next) {
  const header = "x-kimepop-parent-version";
  const raw = req.get(header);
  let parentVersion;
  if (raw !== undefined) {
    if (req.headersDistinct?.[header]?.length > 1 || typeof raw !== "string" ||
        !/^[1-9][0-9]{0,15}$/.test(raw) || !Number.isSafeInteger(Number(raw)))
      return next(new ValidationError("Send one positive decimal integer in X-Kimepop-Parent-Version."));
    parentVersion = Number(raw);
  }
  const limit = require("./documentFiles").uploadLimit();
  const size = Number(req.get("content-length"));
  const type = req.get("content-type");
  if (
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > limit + 8192 ||
    !/^multipart\/form-data\s*;\s*boundary=(?:"[^"\r\n]{1,70}"|[^\s;]{1,70})$/i.test(type || "") ||
    req.get("content-encoding")
  )
    return reject();
  try {
    const chunks = [];
    let received = 0;
    for await (const chunk of req) {
      received += chunk.length;
      if (received > size) failure();
      chunks.push(chunk);
    }
    if (received !== size) failure();
    const values = [
      ...(await new Response(Buffer.concat(chunks, received), {
        headers: { "content-type": type },
      }).formData()),
    ];
    const [field, file] = values[0] || [];
    if (values.length !== 1 || field !== "file" || !file?.name || !file.size) failure();
    if (file.size > limit) return reject(true);
    req.file = { name: file.name, contentType: file.type, bytes: Buffer.from(await file.arrayBuffer()) };
    if (parentVersion !== undefined) req.file.parentVersion = parentVersion;
  } catch {
    return reject();
  }
  return next();

  function reject(oversized = false) {
    return res.status(oversized || size > limit + 8192 ? 413 : 400).json({
      success: false,
      message: "Send one supported file with a known size within the upload limit.",
    });
  }
}

function install({
  documents,
  router,
  names,
  idField,
  permissions,
  controllers,
  authenticate,
  authorize,
  operation,
  makeControllerCallback,
  limits,
  middleware,
}) {
  const extra = (key) => (Array.isArray(middleware[key]) ? middleware[key] : []);
  const fail = () => {
    throw Error("Review document route wiring and regenerate.");
  };
  if (!authenticate || typeof authorize !== "function" || !permissions) fail();
  const repository = documents.repository();
  if (repository?.idField !== idField || typeof repository.documentRequest !== "function") fail();
  for (const { name, method, path, permission, read } of documents.routes) {
    const alias = name === "unarchive",
      csv = name === "export";
    const parentAction = alias ? "restore" : csv ? "list" : "find";
    const controller = controllers[parentAction + (csv ? names.plural : names.singular)];
    if (
      !permission ||
      permission !== permissions[alias ? "restore" : name] ||
      (!alias && (!read || read !== permissions.read)) ||
      typeof controller !== "function"
    )
      fail();
    const url = path.replace("{id}", ":" + idField).replace("{attachmentKey}", ":attachmentKey");
    const verb = method.toLowerCase();
    const invoke = async (request) => {
      try {
        return await repository.documentRequest(name, request);
      } catch (error) {
        // Even a local development SQL error may include the inserted blob.
        // Only forward messages explicitly classified by the application.
        const failure = error instanceof AppError ? error : new SystemError("The document operation failed.");
        return handleControllerError(failure, { correlationId: request.correlationId, log: request.log });
      }
    };
    router[verb](
      url,
      authenticate,
      authorize(permission),
      ...(read ? [authorize(read)] : []),
      ...limits(verb, url),
      ...extra(parentAction),
      ...extra(name),
      ...(name === "uploadFile" ? [multipart] : []),
      makeControllerCallback(
        alias ? controller : invoke,
        null,
        null,
        null,
        operation(alias ? "restore" : name),
      ),
    );
  }
}
module.exports = { install };
